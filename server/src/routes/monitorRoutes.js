import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { parseIfMatchVersion } from '../validators/monitorValidator.js';

export function createMonitorRouter({ monitorService, analyticsService, writeLimiter }) {
  const router = Router();
  router.use(requireAuth);

  router.post('/', writeLimiter, async (req, res, next) => {
    try {
      const created = await monitorService.createMonitor(req.principal.ownerId, req.body);
      res.setHeader('ETag', String(created.configVersion));
      res.status(201).location(`/api/monitors/${created.id}`).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.get('/', async (req, res, next) => {
    try {
      const result = await monitorService.listMonitors(req.principal.ownerId, req.query);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const monitor = await monitorService.getMonitorById(req.principal.ownerId, req.params.id);
      res.setHeader('ETag', String(monitor.configVersion));
      res.status(200).json(monitor);
    } catch (err) {
      next(err);
    }
  });

  router.put('/:id', writeLimiter, async (req, res, next) => {
    try {
      const expectedVersion = parseIfMatchVersion(req.get('If-Match'));
      const updated = await monitorService.updateMonitor(
        req.principal.ownerId,
        req.params.id,
        expectedVersion,
        req.body
      );
      res.setHeader('ETag', String(updated.configVersion));
      res.status(200).json(updated);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id/active', writeLimiter, async (req, res, next) => {
    try {
      const updated = await monitorService.setMonitorActive(
        req.principal.ownerId,
        req.params.id,
        req.body
      );
      res.setHeader('ETag', String(updated.configVersion));
      res.status(200).json(updated);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', writeLimiter, async (req, res, next) => {
    try {
      const deleted = await monitorService.deleteMonitor(req.principal.ownerId, req.params.id);
      res.status(200).json(deleted);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/logs', async (req, res, next) => {
    try {
      const logs = await analyticsService.getMonitorLogs(
        req.principal.ownerId,
        req.params.id,
        req.query
      );
      res.status(200).json(logs);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/stats', async (req, res, next) => {
    try {
      const stats = await analyticsService.getMonitorStats(
        req.principal.ownerId,
        req.params.id,
        req.query
      );
      res.status(200).json(stats);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/incidents', async (req, res, next) => {
    try {
      const incidents = await analyticsService.getMonitorIncidents(
        req.principal.ownerId,
        req.params.id,
        req.query
      );
      res.status(200).json(incidents);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
