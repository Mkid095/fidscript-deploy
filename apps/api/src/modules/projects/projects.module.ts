import { Module, forwardRef } from '@nestjs/common';
import { ProjectsCrudController } from '@/modules/projects/controllers/projects-crud.controller';
import { ProjectsMembersController } from '@/modules/projects/controllers/projects-members.controller';
import { InvitationsController } from '@/modules/projects/controllers/invitations.controller';
import { ProjectsService } from '@/modules/projects/services/projects.service';
import { ProjectCrudService } from '@/modules/projects/services/project-crud.service';
import { ProjectAccessService } from '@/modules/projects/services/project-access.service';
import { ProjectSecretAccessService } from '@/modules/projects/services/project-secret-access.service';
import { ProjectMemberService } from '@/modules/projects/services/project-member.service';
import { ProjectEnvService } from '@/modules/projects/services/project-env.service';
import { ProjectBuildEnvService } from '@/modules/projects/services/project-build-env.service';
import { ProjectInvitationService } from '@/modules/projects/services/project-invitation.service';
import { ProjectApiKeyService } from '@/modules/projects/services/project-api-key.service';
import { ProjectFormatService } from '@/modules/projects/services/project-format.service';
import { ProjectCreateService } from '@/modules/projects/services/project-create.service';
import { ProjectWorkspaceService } from '@/modules/projects/services/project-workspace.service';
import { ProjectProvisionService } from '@/modules/projects/services/project-provision.service';
import { StorageModule } from '@/modules/storage/storage.module';
import { RealtimeModule } from '@/modules/realtime/realtime.module';
import { DatabasesModule } from '@/modules/databases/databases.module';
import { AuthModule } from '@/modules/auth/auth.module';
import { InstantModule } from '@/modules/instant/instant.module';
import { WhatsappModule } from '@/modules/whatsapp/whatsapp.module';
import { DeploymentsModule } from '@/modules/deployments/deployments.module';

@Module({
  controllers: [
    ProjectsCrudController,
    ProjectsMembersController,
    InvitationsController,
  ],
  imports: [
    forwardRef(() => StorageModule),
    forwardRef(() => RealtimeModule),
    forwardRef(() => DatabasesModule),
    forwardRef(() => AuthModule),
    // The data plane and the WhatsApp identity are provisioned with the
    // project (P5.6), so the project's create path needs both services.
    forwardRef(() => InstantModule),
    forwardRef(() => WhatsappModule),
    // The purge path releases a deleted project's domains and webhook
    // through the deployment teardown, before the rows are gone.
    // forwardRef: the deployments module reaches back to projects
    // (through app-auth / storage / auth).
    forwardRef(() => DeploymentsModule),
  ],
  providers: [
    ProjectsService,
    ProjectCrudService,
    ProjectAccessService,
    ProjectSecretAccessService,
    ProjectMemberService,
    ProjectEnvService,
    ProjectBuildEnvService,
    ProjectInvitationService,
    ProjectApiKeyService,
    ProjectFormatService,
    ProjectCreateService,
    ProjectProvisionService,
    ProjectWorkspaceService,
  ],
  exports: [
    ProjectsService,
    ProjectApiKeyService,
    ProjectAccessService,
    ProjectSecretAccessService,
    ProjectMemberService,
    ProjectProvisionService,
    // The build-time pool the deployment build stage exports into its env
    // (C1) — the deployments module consumes it on the build path.
    ProjectBuildEnvService,
    // The workspaces a person belongs to — the overview counts their
    // projects, and a team's project is theirs to reach.
    ProjectWorkspaceService,
  ],
})
export class ProjectsModule {}
