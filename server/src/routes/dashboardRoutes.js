import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';

export function createDashboardRouter({ analyticsService, getOperationalMetricsFn = null }) {
  const router = Router();
  router.use(requireAuth);

  router.get('/summary', async (req, res, next) => {
    try {
      const summary = await analyticsService.getDashboardSummary(req.principal.ownerId);
      res.status(200).json(summary);
    } catch (err) {
      next(err);
    }
  });

  router.get('/fleet-uptime', async (req, res, next) => {
    try {
      const fleetUptime = await analyticsService.getFleetUptime(
        req.principal.ownerId,
        req.query
      );
      res.status(200).json(fleetUptime);
    } catch (err) {
      next(err);
    }
  });

  router.get('/diagnostics', (_req, res, next) => {
    try {
      if (!getOperationalMetricsFn) {
        res.status(200).json({ status: 'unavailable' });
        return;
      }
      res.status(200).json(getOperationalMetricsFn());
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export function createActivityRouter({ analyticsService }) {
  const router = Router();
  router.use(requireAuth);

  router.get('/', async (req, res, next) => {
    try {
      const activity = await analyticsService.getGlobalActivity(
        req.principal.ownerId,
        req.query
      );
      res.status(200).json(activity);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
