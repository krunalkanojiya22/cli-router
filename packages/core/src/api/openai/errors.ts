import type { OpenAIError } from "@agent-router/schema";

export class ApiError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 408 | 409 | 429 | 500 | 502 | 503 | 504,
    message: string,
    readonly type: string = "invalid_request_error",
    readonly code: string | null = null,
    readonly param: string | null = null,
    readonly headers: Record<string, string> = {},
  ) { super(message); }
  toBody(): OpenAIError { return { error: { message: this.message, type: this.type, param: this.param, code: this.code } }; }
}
export const E = {
  unauthorized: (m = "Incorrect API key provided.") => new ApiError(401, m, "invalid_request_error", "invalid_api_key"),
  forbidden: (m: string, code = "forbidden") => new ApiError(403, m, "invalid_request_error", code),
  unknownModel: (name: string) => new ApiError(404, `The model '${name}' does not exist`, "invalid_request_error", "model_not_found", "model"),
  bad: (m: string, param: string | null = null, code: string | null = null) => new ApiError(400, m, "invalid_request_error", code, param),
  busy: (m: string) => new ApiError(429, m, "rate_limit_error", "concurrency_limit_exceeded", null, { "Retry-After": "5" }),
  rate: (m: string) => new ApiError(429, m, "rate_limit_error", "rate_limit_exceeded", null, { "Retry-After": "10" }),
  backend: (m: string) => new ApiError(502, m, "api_error", "backend_error"),
  timeout: (m: string) => new ApiError(504, m, "api_error", "backend_timeout"),
};
