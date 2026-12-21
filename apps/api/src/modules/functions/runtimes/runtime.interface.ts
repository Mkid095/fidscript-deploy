export interface InvocationResult {
  success: boolean;
  output?: string;
  error?: string;
  durationMs: number;
  memoryUsedMb?: number;
  /**
   * The function's own HTTP answer, as it returned it (R2). The sandbox wraps
   * the return value in an envelope: `{ ok, status, headers, body }`. When
   * the handler returned a web `Response` or a `{ statusCode, headers, body }`
   * object, these fields carry it; otherwise status is 200 and body is the
   * returned value. Absent on runner-level failures (spawn/kill), where
   * `success` is false and `error` explains why.
   */
  ok?: boolean;
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface Runtime {
  name: string;
  version: string;
  supportedExtensions: string[];
  build(functionPath: string, envVars: Record<string, string>): Promise<string>;
  invoke(functionPath: string, payload: string, timeoutSeconds: number): Promise<InvocationResult>;
  validateCode(code: string): boolean;
}

export const RUNTIME = Symbol('RUNTIME');