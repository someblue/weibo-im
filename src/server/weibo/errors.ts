import { NextResponse } from "next/server";

export class WeiboApiError extends Error {
  public readonly statusCode: number;
  public readonly errorCode: string;

  constructor(message: string, statusCode: number, errorCode: string) {
    super(message);
    this.name = "WeiboApiError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

export class SessionMissingError extends WeiboApiError {
  constructor(message: string = "Weibo session cookie is not configured") {
    super(message, 401, "SESSION_MISSING");
    this.name = "SessionMissingError";
  }
}

export class SessionExpiredError extends WeiboApiError {
  constructor(message: string = "Weibo session has expired or is invalid") {
    super(message, 401, "SESSION_EXPIRED");
    this.name = "SessionExpiredError";
  }
}

export class InvalidParamsError extends WeiboApiError {
  constructor(message: string) {
    super(message, 400, "INVALID_PARAMS");
    this.name = "InvalidParamsError";
  }
}

export class UpstreamBusinessError extends WeiboApiError {
  constructor(message: string, errorCode: string = "UPSTREAM_BUSINESS_ERROR") {
    super(message, 502, errorCode);
    this.name = "UpstreamBusinessError";
  }
}

export class UpstreamProtocolError extends WeiboApiError {
  constructor(message: string = "Unexpected upstream response format") {
    super(message, 502, "PROTOCOL_ERROR");
    this.name = "UpstreamProtocolError";
  }
}

export class UpstreamTimeoutError extends WeiboApiError {
  constructor(message: string = "Upstream request timed out") {
    super(message, 504, "UPSTREAM_TIMEOUT");
    this.name = "UpstreamTimeoutError";
  }
}

export class UpstreamNetworkError extends WeiboApiError {
  constructor(message: string = "Upstream network request failed") {
    super(message, 502, "UPSTREAM_ERROR");
    this.name = "UpstreamNetworkError";
  }
}

function sanitizeErrorMessage(rawMessage: string): string {
  let sanitized = rawMessage.replace(/SUB=[^;]+/gi, "SUB=[REDACTED]");
  sanitized = sanitized.replace(/Cookie:[^\r\n]+/gi, "Cookie: [REDACTED]");
  sanitized = sanitized.replace(/([A-Za-z]:)?[/\\][\w.\-_/\\]+/g, "[PATH]");
  return sanitized;
}

export function toErrorResponse(error: unknown): NextResponse {
  if (error instanceof WeiboApiError) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: error.errorCode,
          message: sanitizeErrorMessage(error.message),
        },
      },
      { status: error.statusCode, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  if (error instanceof DOMException && error.name === "TimeoutError") {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "UPSTREAM_TIMEOUT",
          message: "Upstream request timed out",
        },
      },
      { status: 504, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  if (error instanceof Error) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "An unexpected internal error occurred",
        },
      },
      { status: 500, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  return NextResponse.json(
    {
      ok: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected internal error occurred",
      },
    },
    { status: 500, headers: { "Cache-Control": "private, no-store" } }
  );
}
