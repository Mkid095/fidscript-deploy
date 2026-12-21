'use server';

import { revalidatePath } from 'next/cache';

import { serverApi as api } from '@/lib/api/server';

/**
 * What can be done to a deployment.
 *
 * Stop it, start it again, roll back to the one before it, or take it
 * away. Every one of them is the platform's — the console asks.
 */

export async function stopDeploymentAction(
  projectId: string,
  deploymentId: string,
): Promise<{ ok?: boolean; error?: string }> {
  return act(
    projectId,
    deploymentId,
    `/projects/${projectId}/deployments/${deploymentId}/stop`,
  );
}

export async function restartDeploymentAction(
  projectId: string,
  deploymentId: string,
): Promise<{ ok?: boolean; error?: string }> {
  return act(
    projectId,
    deploymentId,
    `/projects/${projectId}/deployments/${deploymentId}/restart`,
  );
}

/**
 * Cancel a deployment that has not reached production: a queued one
 * becomes CANCELLED and the queue behind it moves; a stuck cutover is
 * finished when the new container is healthy, torn down when it is not.
 */
export async function cancelDeploymentAction(
  projectId: string,
  deploymentId: string,
): Promise<{ ok?: boolean; error?: string }> {
  return act(
    projectId,
    deploymentId,
    `/projects/${projectId}/deployments/${deploymentId}/cancel`,
  );
}

/**
 * Finish a cutover the row is stuck in: the new container is probed, and
 * when it answers, the flip completes and the lane releases.
 */
export async function finalizeDeploymentAction(
  projectId: string,
  deploymentId: string,
): Promise<{ ok?: boolean; error?: string }> {
  return act(
    projectId,
    deploymentId,
    `/projects/${projectId}/deployments/${deploymentId}/finalize`,
  );
}

/**
 * Retry a deployment that failed: the same source, a new build. The new
 * row records the failed one it is the attempt of, so the history reads
 * "a retry of" instead of a second, unexplained build.
 */
export async function retryDeploymentAction(
  projectId: string,
  deploymentId: string,
  input: { gitUrl: string; branch: string; retriedFrom?: string },
): Promise<{ ok?: boolean; deploymentId?: string; error?: string }> {
  if (!input.gitUrl.trim()) {
    return { error: 'The deployment has no source to build again.' };
  }
  try {
    const result = await api.post<{ deployment?: { id: string }; id?: string }>(
      `/projects/${projectId}/deployments`,
      {
        source: {
          type: 'git',
          git: { url: input.gitUrl, branch: input.branch || 'main' },
        },
        branch: input.branch || 'main',
        triggerSource: 'retry',
        ...(input.retriedFrom ? { retriedFrom: input.retriedFrom } : {}),
      },
    );
    revalidatePath(`/projects/${projectId}/deployments`);
    const id = result.deployment?.id ?? result.id;
    return id
      ? { ok: true, deploymentId: id }
      : { error: 'The retry did not start.' };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The deployment could not be retried.',
    };
  }
}

/**
 * Retry a FAILED deployment on its OWN row: the same commit, the same
 * record, its next attempt — the queue caps it at five. This is different
 * from `retryDeploymentAction`, which starts a NEW row (a redeploy of the
 * source): that is for "build it again from scratch", this is "give the
 * platform one more try at this exact one". A person at 3am gets the
 * capped one; the row's own timeline keeps the history.
 */
export async function retryInPlaceAction(
  projectId: string,
  deploymentId: string,
): Promise<{ ok?: boolean; error?: string }> {
  return act(
    projectId,
    deploymentId,
    `/projects/${projectId}/deployments/${deploymentId}/retry`,
  );
}

/** Go back to the deployment that was live before this one. */
export async function rollbackDeploymentAction(
  projectId: string,
  deploymentId: string,
  targetDeploymentId?: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.post(
      `/projects/${projectId}/deployments/${deploymentId}/rollback`,
      {
        ...(targetDeploymentId ? { targetDeploymentId } : {}),
      },
    );
    revalidatePath(`/projects/${projectId}/deployments`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The rollback could not be started.',
    };
  }
}

/** Take the deployment away — the container, the image and the record. */
export async function destroyDeploymentAction(
  projectId: string,
  deploymentId: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.delete(`/projects/${projectId}/deployments/${deploymentId}`);
    revalidatePath(`/projects/${projectId}/deployments`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The deployment could not be removed.',
    };
  }
}

/**
 * Deploy it again.
 *
 * The same source, built again — which is what somebody means when the
 * build was right but the environment was not.
 */
export async function redeployAction(
  projectId: string,
  input: { gitUrl: string; branch: string; subdomain?: string },
): Promise<{ ok?: boolean; deploymentId?: string; error?: string }> {
  if (!input.gitUrl.trim()) {
    return { error: 'The deployment has no source to deploy again.' };
  }

  try {
    const result = await api.post<{ deployment?: { id: string }; id?: string }>(
      `/projects/${projectId}/deployments`,
      {
        source: {
          type: 'git',
          git: {
            url: input.gitUrl,
            branch: input.branch || 'main',
          },
        },
        branch: input.branch || 'main',
        ...(input.subdomain ? { subdomain: input.subdomain } : {}),
      },
    );

    revalidatePath(`/projects/${projectId}/deployments`);
    const id = result.deployment?.id ?? result.id;
    return id
      ? { ok: true, deploymentId: id }
      : { error: 'The deployment did not start.' };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The deployment could not be started again.',
    };
  }
}

/** Deploy on every push to the branch. */
export async function setAutoDeployAction(
  projectId: string,
  enabled: boolean,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.patch(`/projects/${projectId}/auto-deploy`, { enabled });
    revalidatePath(`/projects/${projectId}/deployments`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error ? err.message : 'The setting could not be saved.',
    };
  }
}

/**
 * Register the GitHub webhook again.
 *
 * For when GitHub lost it — the owner cleaned up hooks, the repo moved,
 * the token was replaced. The platform re-registers it with the owner's
 * own connection; the old registration goes with it.
 */
export async function reconnectWebhookAction(
  projectId: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.post(`/projects/${projectId}/git-integration/webhook/reconnect`);
    revalidatePath(`/projects/${projectId}/deployments`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The webhook could not be re-registered.',
    };
  }
}

/**
 * The application's ceilings: how much memory and how much CPU its
 * container may claim. The host runs the platform and every project on it,
 * so the values have a floor and a ceiling — the platform's own.
 */
export async function saveBuildResourcesAction(
  projectId: string,
  input: { memoryLimitMb?: number; cpuLimitMillicpu?: number },
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.patch(`/projects/${projectId}/build-config`, {
      ...(input.memoryLimitMb !== undefined && Number.isFinite(input.memoryLimitMb)
        ? { memoryLimitMb: Math.round(input.memoryLimitMb) }
        : {}),
      ...(input.cpuLimitMillicpu !== undefined && Number.isFinite(input.cpuLimitMillicpu)
        ? { cpuLimitMillicpu: Math.round(input.cpuLimitMillicpu) }
        : {}),
    });
    revalidatePath(`/projects/${projectId}/deployments`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The settings could not be saved.',
    };
  }
}

/**
 * The replacement doctrine and its blue-green gates: how versions replace
 * each other, whether a verified candidate promotes itself or waits, and
 * how the platform watches a promoted version and rolls back on its own.
 */
export async function saveBuildStrategyAction(
  projectId: string,
  input: {
    strategy?: string;
    autoPromote?: boolean;
    autoRollback?: boolean;
    drainSeconds?: number;
    rollbackWindowMinutes?: number;
    verificationWindowSeconds?: number;
    verificationErrorRatePct?: number;
    verificationMinSamples?: number;
    resourceGuard?: string;
    migrateCommand?: string | null;
    verifyCommand?: string | null;
  },
): Promise<{ ok?: boolean; error?: string }> {
  const num = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined;
  try {
    await api.patch(`/projects/${projectId}/build-config`, {
      ...(input.strategy ? { strategy: input.strategy } : {}),
      ...(typeof input.autoPromote === 'boolean'
        ? { autoPromote: input.autoPromote }
        : {}),
      ...(typeof input.autoRollback === 'boolean'
        ? { autoRollback: input.autoRollback }
        : {}),
      ...(() => {
        const v = num(input.drainSeconds);
        return v !== undefined ? { drainSeconds: v } : {};
      })(),
      ...(() => {
        const v = num(input.rollbackWindowMinutes);
        return v !== undefined ? { rollbackWindowMinutes: v } : {};
      })(),
      ...(() => {
        const v = num(input.verificationWindowSeconds);
        return v !== undefined ? { verificationWindowSeconds: v } : {};
      })(),
      ...(() => {
        const v =
          typeof input.verificationErrorRatePct === 'number' &&
          Number.isFinite(input.verificationErrorRatePct)
            ? input.verificationErrorRatePct
            : undefined;
        return v !== undefined ? { verificationErrorRatePct: v } : {};
      })(),
      ...(() => {
        const v = num(input.verificationMinSamples);
        return v !== undefined ? { verificationMinSamples: v } : {};
      })(),
      ...(input.resourceGuard ? { resourceGuard: input.resourceGuard } : {}),
      ...(input.migrateCommand !== undefined
        ? { migrateCommand: input.migrateCommand || null }
        : {}),
      ...(input.verifyCommand !== undefined
        ? { verifyCommand: input.verifyCommand || null }
        : {}),
    });
    revalidatePath(`/projects/${projectId}/deployments`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The deployment strategy could not be saved.',
    };
  }
}

/**
 * Promote a verified blue-green candidate by hand: the owner's button.
 * The platform probes the candidate, and when it answers, runs the flip —
 * traffic to the new version, the previous one drained and kept.
 */
export async function promoteDeploymentAction(
  projectId: string,
  deploymentId: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.post(`/projects/${projectId}/deployments/${deploymentId}/promote`, {});
    revalidatePath(`/projects/${projectId}/deployments`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The candidate could not be promoted.',
    };
  }
}

/**
 * The environment gate and the operator's own requirements: what a missing
 * required variable may do to a deployment, and which variables a
 * deployment may not proceed without. Names and metadata only — the values
 * are set in the environment step and encrypted on the platform.
 */
export async function saveEnvironmentGateAction(
  projectId: string,
  input: {
    envGate?: 'fail' | 'warn' | 'off';
    requiredEnvVars?: string[];
    envRequirements?: Array<{
      key: string;
      required?: boolean;
      stage?: 'build' | 'runtime' | 'both';
      visibility?: 'public' | 'private' | 'internal';
      note?: string;
    }>;
  },
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.patch(`/projects/${projectId}/build-config`, {
      ...(input.envGate !== undefined ? { envGate: input.envGate } : {}),
      ...(input.requiredEnvVars !== undefined
        ? { requiredEnvVars: input.requiredEnvVars }
        : {}),
      ...(input.envRequirements !== undefined
        ? {
            envRequirements: input.envRequirements.map((req) => ({
              key: req.key,
              ...(req.required !== undefined ? { required: req.required } : {}),
              ...(req.stage !== undefined ? { stage: req.stage } : {}),
              ...(req.visibility !== undefined
                ? { visibility: req.visibility }
                : {}),
              ...(req.note !== undefined ? { note: req.note } : {}),
            })),
          }
        : {}),
    });
    revalidatePath(`/projects/${projectId}/deployments`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The environment settings could not be saved.',
    };
  }
}

/**
 * Apply the saved settings to what is running **now**: the live container
 * is re-run from the same image under the new ceilings. Not a new version —
 * the envelope changes, the application does not.
 */
export async function applyBuildConfigAction(
  projectId: string,
): Promise<{ ok?: boolean; error?: string; applied?: boolean }> {
  try {
    const result = await api.post<{ success?: boolean; error?: string }>(
      `/projects/${projectId}/deployments/apply-build-config`,
    );
    revalidatePath(`/projects/${projectId}/deployments`);
    if (result && result.success === false) {
      return {
        error:
          result.error ??
          'The application came back up, but not under the new settings.',
      };
    }
    return { ok: true, applied: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The settings could not be applied.',
    };
  }
}

async function act(
  projectId: string,
  deploymentId: string,
  path: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.post(path);
    revalidatePath(`/projects/${projectId}/deployments`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The deployment could not be changed.',
    };
  }
}

/**
 * The project's environment variables — the values a deployment builds with.
 *
 * The names are the half a screen shows; the values are encrypted on the
 * platform and returned masked. Writing replaces a key's value; a delete
 * removes the key. None of it touches a deployment's build, only what the
 * next build reads.
 */

export interface ProjectEnvVar {
  key: string;
  value: string;
}

/** Read the project's stored variables. Values come back masked. */
export async function getProjectEnvVarsAction(
  projectId: string,
): Promise<{ ok?: boolean; error?: string; envVars: ProjectEnvVar[] }> {
  try {
    const result = await api.get<{ envVars: ProjectEnvVar[] }>(
      `/projects/${projectId}/env-vars`,
    );
    return { ok: true, envVars: result.envVars ?? [] };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The variables could not be read.',
      envVars: [],
    };
  }
}

/** Write one or more variables, replacing whatever is stored under each key. */
export async function saveProjectEnvVarsAction(
  projectId: string,
  envVars: ProjectEnvVar[],
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.put(`/projects/${projectId}/env-vars`, {
      envVars: envVars.filter((entry) => entry.key.trim().length > 0),
    });
    revalidatePath(`/projects/${projectId}/deployments`);
    return { ok: true };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The variable could not be saved.',
    };
  }
}

/** Remove one variable by key. */
export async function deleteProjectEnvVarAction(
  projectId: string,
  key: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.delete(`/projects/${projectId}/env-vars/${encodeURIComponent(key)}`);
    revalidatePath(`/projects/${projectId}/deployments`);
    return { ok: true };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The variable could not be removed.',
    };
  }
}
