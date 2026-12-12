import React from 'react';
import { Link } from 'react-router-dom';
import { PageHeader } from '../components/layout/PageHeader.jsx';
import { GlassCard } from '../components/ui/GlassCard.jsx';

export function NotFoundPage() {
  return (
    <div>
      <PageHeader
        title="Page Not Found"
        subtitle="The requested PulseWatch route could not be found."
      />
      <GlassCard>
        <p className="pw-help" style={{ marginTop: 0 }}>
          Verify the URL or navigate back to your active monitoring views.
        </p>
        <div className="pw-actions-row" style={{ marginTop: 14 }}>
          <Link to="/" className="pw-btn pw-btn-primary">
            Go to Dashboard
          </Link>
          <Link to="/monitors" className="pw-btn">
            View Endpoints
          </Link>
        </div>
      </GlassCard>
    </div>
  );
}
