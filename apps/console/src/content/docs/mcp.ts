import type { DocPage } from './types';

export const mcp: DocPage = {
  slug: 'mcp',
  title: 'MCP — the platform for agents',
  description:
    'The platform’s own tools, exposed to an AI agent over the Model Context Protocol — and the key switch that says which of them a key may reach.',
  group: 'Platform',
  blocks: [
    {
      paragraphs: [
        'An agent that can do work needs the platform’s work as tools it can call. The MCP server is that: every tool is a thin call into the platform’s own SDK, and the server holds no logic of its own — what it can do is what your key can do, and no more.',
        'Two pieces make it whole. The server itself, which runs on your machine and speaks the protocol to your agent. And the switch on the platform side: an API key is either open to MCP or it is not, and when it is open the scopes it carries say which of the tools it may reach. Before every call the server asks the platform for both, and the answer that is missing is the answer that denies.',
      ],
    },
    {
      heading: 'The server',
      code: [
        {
          label: 'Put it on the machine',
          code: `npm install --registry=https://registry.fidscript.com -g @fidscript-deploy/mcp-server`,
        },
        {
          label: 'Wire it into an agent',
          code: `{
  "mcpServers": {
    "fidscript": {
      "command": "fidscript-mcp",
      "env": {
        "FIDSCRIPT_API_KEY": "fpk_…",
        "FIDSCRIPT_API_URL": "https://api.fidscript.com"
      }
    }
  }
}`,
        },
      ],
      note: {
        kind: 'note',
        title: 'The check is closed by default',
        body: 'Before each tool the server asks the platform: can this key do MCP, and for which scopes? The platform that is not reached is a refusal. A key that is not switched on is a refusal. The refusal is the answer, not the trying again.',
      },
    },
    {
      heading: 'The switch on the key',
      paragraphs: [
        'The switch and the scope list live on the key, and changing them is the owner’s act. A session cannot flip the switch — MCP is the key’s way in, not the signed-in person’s — and a key that carries no MCP scope list carries the whole: an empty list means “every tool”, while any list you write down is a hard ceiling the key may not pass.',
      ],
      code: [
        {
          label: 'The API',
          code: `POST   /api/v1/mcp/keys/:id/enable       the key, open to MCP
POST   /api/v1/mcp/keys/:id/disable      the key, closed to it
PATCH  /api/v1/mcp/keys/:id/scopes       { scopes: [ … ] } — each against the catalogue that is
GET    /api/v1/mcp/tools                  the tools, and the scopes each of them needs
GET    /api/v1/mcp/permissions            this key's own: the switch, and the list
GET    /api/v1/mcp/keys/:id              the one, by the one who made it`,
        },
      ],
    },
    {
      heading: 'The skill, on the machine that has an agent',
      paragraphs: [
        'The platform’s own CLI carries the one that puts the skill on the machine: it writes the operator’s skill — when the platform’s work is the work, and how the sign-in is done, and the commands — and, when the key is on the machine, the piece that wires the server into the agent, on the agent’s own shelf.',
      ],
      code: [
        {
          label: 'The CLI',
          code: `fidscript skill install              the skill, and the wiring, on the machine
fidscript skill install --agent claude      and on the agent's own shelf, with its own wiring
fidscript skill install --agent cursor      the same, and the server's block into the agent's own file
fidscript skill remove`,
        },
      ],
    },
    {
      heading: 'Where the list does not meet the door',
      note: {
        kind: 'warning',
        title: 'The catalogue and the server do not always agree on a name',
        body: 'The tool catalogue the platform serves and the tools the server actually advertises use different names for some families. A key with no MCP scopes reaches every tool before the names are ever looked up, so it works; a scoped key is checked against the catalogue by name, and a name the catalogue does not carry comes back as “unknown tool”. Until the two are one, build the scope list from the names the catalogue serves, and check a scoped key against each tool it must reach.',
      },
    },
  ],
};
