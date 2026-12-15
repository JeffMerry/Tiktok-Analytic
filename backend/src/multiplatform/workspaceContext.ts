import type { RequestHandler } from 'express';
import { requireToken } from '../services/security';

export interface WorkspaceContext { workspaceId: string; role: 'operator' }
/** One server-selected workspace. This does not implement multi-team membership. */
export function requireWorkspaceContext(env: NodeJS.ProcessEnv = process.env): RequestHandler {
  const authenticate = requireToken(env.SYNC_API_TOKEN || '');
  const workspace = env.DEFAULT_WORKSPACE_ID;
  return (req, res, next) => authenticate(req, res, () => {
    if (!workspace || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(workspace)) {
      res.status(503).json({ success: false, code: 'WORKSPACE_NOT_CONFIGURED' }); return;
    }
    const candidates = [req.headers['x-workspace-id'], req.params.workspaceId, req.params.workspace_id,
      req.query.workspaceId, req.query.workspace_id, req.body?.workspaceId, req.body?.workspace_id];
    if (candidates.some(value => value !== undefined && value !== workspace)) {
      res.status(403).json({ success: false, code: 'WORKSPACE_FORBIDDEN' }); return;
    }
    res.locals.workspaceContext = Object.freeze({ workspaceId: workspace, role: 'operator' } satisfies WorkspaceContext);
    next();
  });
}
