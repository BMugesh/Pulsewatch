import React, { useEffect, useRef, useState } from 'react';

function defaultIsWebGLSupported() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (navigator.userAgent?.includes('jsdom')) return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

export function FacetShardCanvas({
  webglSupportedFn = defaultIsWebGLSupported,
  loadThreeFn = () => import('three'),
} = {}) {
  const containerRef = useRef(null);
  const [fallbackActive, setFallbackActive] = useState(false);

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

    if (prefersReduced || !webglSupportedFn()) {
      setFallbackActive(true);
      return undefined;
    }

    let cancelled = false;
    let animationFrameId = null;
    let renderer = null;
    let cleanupListeners = null;
    const geometries = [];
    const materials = [];

    (async () => {
      try {
        const THREE = await loadThreeFn();
        if (cancelled || !containerRef.current) return;

        const container = containerRef.current;
        const width = container.clientWidth || 640;
        const height = container.clientHeight || 560;

        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 100);
        camera.position.set(0, 0, 7.5);

        renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'high-performance' });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(width, height);
        container.appendChild(renderer.domElement);

        // Studio lighting: emerald green & soft lavender iridescence
        const ambient = new THREE.AmbientLight(0xdcdce0, 0.35);
        scene.add(ambient);

        const greenLight = new THREE.PointLight(0x36d67e, 38, 22);
        greenLight.position.set(-3.5, 2.8, 4.2);
        scene.add(greenLight);

        const lavenderLight = new THREE.PointLight(0xb9abff, 34, 22);
        lavenderLight.position.set(3.8, -2.2, 4.5);
        scene.add(lavenderLight);

        const rimLight = new THREE.DirectionalLight(0xffffff, 1.1);
        rimLight.position.set(0, 5, -3);
        scene.add(rimLight);

        const shardGroup = new THREE.Group();
        scene.add(shardGroup);

        const glassMat = new THREE.MeshPhysicalMaterial({
          color: 0x0b0d12,
          roughness: 0.14,
          metalness: 0.22,
          clearcoat: 1.0,
          clearcoatRoughness: 0.08,
          iridescence: 0.85,
          iridescenceIOR: 1.35,
          reflectivity: 0.9,
          transparent: true,
          opacity: 0.92,
          flatShading: true,
        });
        materials.push(glassMat);

        const wireMat = new THREE.MeshBasicMaterial({
          color: 0x36d67e,
          wireframe: true,
          transparent: true,
          opacity: 0.14,
        });
        materials.push(wireMat);

        // Build fractured smoked-glass shard cluster
        const shardConfigs = [
          { pos: [0, 0.1, 0], scale: [1.45, 2.05, 0.68], rot: [0.3, 0.4, 0.15] },
          { pos: [-1.45, 0.85, -0.5], scale: [0.75, 1.35, 0.45], rot: [0.7, -0.4, 0.5] },
          { pos: [1.35, -0.7, -0.35], scale: [0.85, 1.45, 0.5], rot: [-0.4, 0.6, -0.3] },
          { pos: [0.95, 1.25, -0.8], scale: [0.6, 0.95, 0.35], rot: [0.2, 0.9, 0.6] },
          { pos: [-1.05, -1.1, -0.6], scale: [0.65, 1.05, 0.4], rot: [-0.5, -0.3, 0.4] },
        ];

        const shards = shardConfigs.map((cfg, idx) => {
          const geo = idx % 2 === 0 ? new THREE.IcosahedronGeometry(1, 0) : new THREE.OctahedronGeometry(1, 0);
          geometries.push(geo);
          const mesh = new THREE.Mesh(geo, glassMat);
          mesh.position.set(...cfg.pos);
          mesh.scale.set(...cfg.scale);
          mesh.rotation.set(...cfg.rot);

          if (idx === 0) {
            const wire = new THREE.Mesh(geo, wireMat);
            wire.scale.setScalar(1.015);
            mesh.add(wire);
          }

          shardGroup.add(mesh);
          return { mesh, baseY: cfg.pos[1], speed: 0.3 + idx * 0.08 };
        });

        let pointerX = 0;
        let pointerY = 0;

        const onPointerMove = (e) => {
          const rect = container.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          pointerX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
          pointerY = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
        };

        const onResize = () => {
          if (!containerRef.current || !renderer) return;
          const w = containerRef.current.clientWidth || 640;
          const h = containerRef.current.clientHeight || 560;
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h);
        };

        const clock = new THREE.Clock();

        const stopLoop = () => {
          if (animationFrameId !== null) {
            window.cancelAnimationFrame(animationFrameId);
            animationFrameId = null;
          }
        };

        const renderLoop = () => {
          animationFrameId = null;
          if (cancelled || document.hidden) return;
          const elapsed = clock.getElapsedTime();

          shardGroup.rotation.y += (pointerX * 0.35 + elapsed * 0.08 - shardGroup.rotation.y) * 0.04;
          shardGroup.rotation.x += (pointerY * 0.22 - shardGroup.rotation.x) * 0.04;

          for (const item of shards) {
            item.mesh.position.y = item.baseY + Math.sin(elapsed * item.speed) * 0.1;
          }

          renderer.render(scene, camera);
          if (!cancelled && !document.hidden) {
            animationFrameId = window.requestAnimationFrame(renderLoop);
          }
        };

        const startLoop = () => {
          if (cancelled || document.hidden || animationFrameId !== null) return;
          animationFrameId = window.requestAnimationFrame(renderLoop);
        };

        const onVisibilityChange = () => {
          if (document.hidden) {
            stopLoop();
            clock.stop();
          } else {
            clock.start();
            startLoop();
          }
        };

        container.addEventListener('pointermove', onPointerMove);
        window.addEventListener('resize', onResize);
        document.addEventListener('visibilitychange', onVisibilityChange);
        cleanupListeners = () => {
          container.removeEventListener('pointermove', onPointerMove);
          window.removeEventListener('resize', onResize);
          document.removeEventListener('visibilitychange', onVisibilityChange);
        };

        if (!document.hidden) {
          renderLoop();
        } else {
          renderer.render(scene, camera);
        }
      } catch {
        if (!cancelled) {
          setFallbackActive(true);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (animationFrameId !== null) {
        window.cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
      }
      cleanupListeners?.();
      for (const geo of geometries) geo.dispose();
      for (const mat of materials) mat.dispose();
      if (renderer) {
        renderer.dispose();
        renderer.domElement?.remove();
      }
    };
  }, [loadThreeFn, webglSupportedFn]);

  if (fallbackActive) {
    return (
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          background:
            'radial-gradient(circle at 48% 45%, rgba(54,214,126,0.16), transparent 45%), radial-gradient(circle at 65% 58%, rgba(185,171,255,0.16), transparent 50%)',
        }}
      />
    );
  }

  return <div ref={containerRef} className="pw-facet-canvas-layer" aria-hidden="true" />;
}
