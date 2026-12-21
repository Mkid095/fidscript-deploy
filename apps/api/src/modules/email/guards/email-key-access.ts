import { ForbiddenException } from '@nestjs/common';

/** The minimum of the request this policy reads — any Nest/Express Request fits. */
interface KeyAwareRequest {
  user?: {
    isApiKey?: boolean;
    keyType?: 'account' | 'project' | 'email';
    projectId?: string;
    keyPermissions?: string[];
  };
}

/**
 * The project email-surface access policy, shared by every email controller
 * (E2). The controllers all sit behind ApiKeyOrJwtGuard + ProjectMemberGuard,
 * so a PERSON (JWT) or any key whose holder is a project member already
 * passes those; this decides what a key may do WITHIN the project.
 *
 *   - ek_ / fpk_ keys are bound to one project: the URL must be that project.
 *   - fsk_ account keys carry no project of their own. Their owner's
 *     membership in the project is exactly what ProjectMemberGuard just
 *     proved, so the key reaches the project's email surface when it is
 *     unrestricted (no scope list) or carries an email scope — the CLI's
 *     `email webhook` / `email templates` commands run on the owner's login
 *     key and would otherwise 403 here.
 */
export function assertEmailKeyAccess(req: KeyAwareRequest, projectId: string): void {
  const user = req.user;

  if (!user?.isApiKey) return;

  // A sending key or a project key speaks for exactly one project.
  if (user.keyType === 'email' || user.keyType === 'project') {
    if (user.projectId !== projectId) {
      throw new ForbiddenException('API key does not have access to this project');
    }
    return;
  }

  // Account key: membership is proven; now the key's own scope list.
  const perms = user.keyPermissions ?? [];
  if (perms.length === 0) return; // unrestricted within the owner's rights
  const hasEmailScope = perms.some(
    (p) => p === 'email:send' || p === 'email:read' || p === 'email:write' || p.startsWith('email:'),
  );
  if (!hasEmailScope) {
    throw new ForbiddenException(
      'API key lacks an email scope for this route (needs email:send, email:read or email:write)',
    );
  }
}
