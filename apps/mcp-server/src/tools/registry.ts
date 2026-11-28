/**
 * Registry MCP tools — the project's slice of the platform's registry,
 * for the agents that work on the project.
 *
 * Read-only, on purpose: an agent may look at the connections, the
 * catalogue, and the project's choices — and the configuration it runs
 * with. Assigning a package is the owner's act, on the owner's machine,
 * and publishing is the registry's act with the owner's token. The tool
 * set says what is, and how it is wired; it does not move the pieces.
 */
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { FidscriptSDK } from '@fidscript-deploy/sdk';

export const registryTools: Tool[] = [
  {
    name: 'registry_status',
    description:
      'The project’s registry: connected accounts, assigned packages, updates waiting, open notices, and the update policy.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID' },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'registry_packages',
    description:
      'What the registry holds, with the project’s choices marked: name, latest version, whether the project assigned it, what its builds carry.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID' },
        scope: { type: 'string', description: 'Optional: filter to a scope, e.g. @soostori' },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'registry_config',
    description:
      'The registry configuration for this project: the registry address, the scopes, the environment variable the token lives in, and the install rules. No credentials in it — by design.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID' },
      },
      required: ['projectId'],
    },
  },
];

export async function handleRegistryTool(
  name: string,
  args: Record<string, unknown>,
  sdk: FidscriptSDK,
): Promise<unknown> {
  const projectId = args.projectId as string;
  switch (name) {
    case 'registry_status':
      return sdk.registry.status(projectId);

    case 'registry_packages':
      return sdk.registry.catalogue(
        projectId,
        args.scope ? { scope: args.scope as string } : undefined,
      );

    case 'registry_config':
      return sdk.registry.configuration(projectId);

    default:
      throw new Error(`Unknown registry tool: ${name}`);
  }
}
