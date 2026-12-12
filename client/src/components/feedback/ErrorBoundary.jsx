import React from 'react';

const CHUNK_ERROR_PATTERN =
  /Failed to fetch dynamically imported module|Loading chunk [\w-]+ failed|Importing a module script failed|error loading dynamically imported module/i;

function isChunkLoadError(error) {
  const message = typeof error?.message === 'string' ? error.message : '';
  const name = typeof error?.name === 'string' ? error.name : '';
  return name === 'ChunkLoadError' || CHUNK_ERROR_PATTERN.test(message);
}

function sanitizeDiagnosticMessage(message) {
  if (typeof message !== 'string' || message.length === 0) return 'Unknown error';
  return message
    .replace(/\?[^\s)]+/g, '?[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .slice(0, 240);
}

export class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      isChunkError: false,
    };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      isChunkError: isChunkLoadError(error),
    };
  }

  componentDidCatch(error, errorInfo) {
    this.props.onError?.(error, errorInfo);
    console.error('[PulseWatch ErrorBoundary]', {
      name: error?.name || 'Error',
      isChunkError: isChunkLoadError(error),
      message: sanitizeDiagnosticMessage(error?.message),
      componentStack:
        typeof errorInfo?.componentStack === 'string'
          ? errorInfo.componentStack.slice(0, 600)
          : '',
    });
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, isChunkError: false });
    }
  }

  handleRecover = () => {
    this.setState({ hasError: false, isChunkError: false });
    this.props.onReset?.();
  };

  handleReload = () => {
    if (typeof this.props.onReload === 'function') {
      this.props.onReload();
      return;
    }
    if (typeof window !== 'undefined' && window.location) {
      window.location.reload();
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { variant = 'page' } = this.props;
    const { isChunkError } = this.state;

    const wrapperStyle =
      variant === 'embedded'
        ? {
            padding: '24px 0',
            maxWidth: 560,
            width: '100%',
            margin: '0 auto',
          }
        : {
            minHeight: '100vh',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px 16px',
          };

    return (
      <div style={wrapperStyle}>
        <div
          className="pw-card"
          role="alert"
          style={{
            maxWidth: 520,
            width: '100%',
            margin: 0,
            borderColor: 'var(--pw-border-strong)',
          }}
        >
          <div style={{ marginBottom: 12 }}>
            <span className="pw-badge pw-badge-down">
              {isChunkError ? 'Update Required' : 'Display Error'}
            </span>
          </div>
          <h2 className="pw-section-title" style={{ fontSize: 20 }}>
            {isChunkError
              ? 'A newer version of PulseWatch is available'
              : 'Something went wrong loading this view'}
          </h2>
          <p className="pw-help" style={{ marginTop: 8, marginBottom: 20, fontSize: 13.5 }}>
            {isChunkError
              ? 'This view could not be loaded because a newer deployment may have replaced its assets. Reload the page to fetch the latest version, or try again.'
              : 'An unexpected error interrupted rendering for this view. You can try loading it again or reload the page.'}
          </p>
          <div className="pw-actions-row">
            <button
              type="button"
              className="pw-btn pw-btn-primary"
              onClick={this.handleRecover}
            >
              Try again
            </button>
            <button
              type="button"
              className="pw-btn"
              onClick={this.handleReload}
            >
              Reload page
            </button>
          </div>
        </div>
      </div>
    );
  }
}
