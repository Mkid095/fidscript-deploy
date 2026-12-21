import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { SystemController } from './system.controller';
import { SystemService } from './system.service';
import { DockerSpaceService } from './docker-space.service';
import { SpaceGuardService } from './space-guard.service';
import { PrismaModule } from '@/prisma/prisma.module';
import { DeploymentsModule } from '@/modules/deployments/deployments.module';

@Module({
  imports: [ConfigModule, PrismaModule, DeploymentsModule],
  controllers: [SystemController],
  providers: [SystemService, DockerSpaceService, SpaceGuardService],
  exports: [SystemService, DockerSpaceService],
})
export class SystemModule {}
