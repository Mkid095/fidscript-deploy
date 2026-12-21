/**
 * CLI command — fidscript configure.
 *
 * Every error message points here ("run: fidscript configure") but it never
 * existed. It sets the two things a machine needs to know: which platform it
 * talks to, and which project is "the current one" for the -p defaults.
 */
import { Command } from 'commander';
import { ask } from '../utils/prompt';
import { loadConfig, saveConfig, loadCredentials } from '../config/index';
import { normalizeUrl } from '../url';

export interface ConfigureContext {
  apiUrl?: string;
}

export function addConfigureCommand(program: Command, ctx: ConfigureContext): void {
  program
    .command('configure')
    .description('Set the API URL and the current project for this machine')
    .action(async () => {
      const cfg = loadConfig();
      const raw = (await ask(`API URL [${cfg.apiUrl || 'required'}]`)) || cfg.apiUrl;
      if (!raw) {
        console.error('Error: an API URL is required');
        process.exit(1);
      }
      // A bare host is normalized (`acme.com` → `https://acme.com`) and a
      // value that is not a usable https URL is refused, not stored: a bad
      // address here is an "Invalid URL" on every later command.
      const apiUrl = normalizeUrl(raw);
      if (!apiUrl) {
        console.error(
          `Error: "${raw}" is not a usable API URL — use https, e.g. https://fidscript.com`,
        );
        process.exit(1);
      }

      // The current project: an id the user pastes, or left as is.
      let currentProject = cfg.currentProject;
      const rawProject = await ask(`Current project id [${currentProject ?? 'none'}]`);
      if (rawProject) currentProject = rawProject;

      saveConfig({ ...cfg, apiUrl, currentProject });
      console.log('Configuration saved to ~/.fidscript/config.json');
      const creds = loadCredentials();
      console.log(
        creds.activeKey || creds.apiKey
          ? 'You have a stored token: commands are ready.'
          : 'No token yet: run `fidscript login`.',
      );
    });
}
