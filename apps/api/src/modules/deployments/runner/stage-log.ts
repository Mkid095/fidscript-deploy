import { PrismaService } from '@/prisma/prisma.service';
import type { Prisma } from '@prisma/client';

/** A stage transition, as recorded on the deployment's `stageLog`. */
export interface StageEntry {
  stage: string;
  at: string;
}

/**
 * Record a stage transition on a deployment: the new stage, its start time
 * on the timeline, and the reason it is there. Every transition writes this,
 * so a row that dies mid-pipeline still says where it died.
 *
 * Its own module — the state service, the verification gate and the
 * promotion path all append to the same timeline, and the timeline's writer
 * must not import any of them.
 */
export async function recordStage(
  prisma: PrismaService,
  deploymentId: string,
  stage: string,
  failureReason?: string,
): Promise<void> {
  const row = await prisma.deployment.findUnique({
    where: { id: deploymentId },
    select: { stageLog: true },
  });
  const log: StageEntry[] = Array.isArray(row?.stageLog)
    ? (row!.stageLog as unknown as StageEntry[])
    : [];
  log.push({ stage, at: new Date().toISOString() });
  await prisma.deployment.update({
    where: { id: deploymentId },
    data: {
      stage,
      stageLog: log as unknown as Prisma.InputJsonValue,
      ...(failureReason !== undefined
        ? { failureReason: failureReason }
        : {}),
    },
  });
}
