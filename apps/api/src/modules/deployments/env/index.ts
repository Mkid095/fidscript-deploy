/**
 * The deployment's environment layer — discovery, validation, and the
 * report they produce. The pre-flight endpoint, the runner gate, and the
 * console all speak this one vocabulary; nothing value-shaped leaves it.
 */

export * from './types';
export { ENV_KEY_RE, parseEnvFileText, parseDockerfileEnv, scanComposeFile } from './parse';
export type { ParsedEnvEntry, DockerfileEnvEntry, ComposeEnvScan } from './parse';
export { EnvDiscoveryService, ENV_EXAMPLE_FILES, COMPOSE_FILE_NAMES } from './discovery.service';
export type { DiscoverOptions, DiscoveryResult } from './discovery.service';
export { EnvValidationService } from './validation.service';
export type { AvailableVar, ValidationSnapshot } from './validation.service';
export { adaptersFor } from './adapters';
export type { EnvAdapter } from './adapters';
