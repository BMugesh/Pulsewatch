import React from 'react';
import { MonitoringHistoryPage } from './MonitoringHistoryPage.jsx';

export function ActivityLogsPage() {
  return (
    <MonitoringHistoryPage
      title="Activity Logs"
      subtitle="Chronological stream of endpoint check events across active monitors."
    />
  );
}
