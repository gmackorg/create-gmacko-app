/**
 * `DataflareCapture`: through the service binding when there is one,
 * straight to `DATAFLARE_HOST/e` when there is not, nothing at all without a
 * project; and a failed send is one `dataflare.capture_failed` warning that
 * names the event, the reason and the status — never the props or ids —
 * and never fails the caller.
 */
import { Effect, Layer, Logger, ManagedRuntime } from "effect";
import { describe, expect, it } from "vitest";

import type { ServerEvent } from "~/lib/analytics";
import {
  capturePayload,
  type DataflareBinding,
  DataflareCapture,
  type DataflareCaptureConfig,
  dataflareMode,
} from "../dataflare/capture";

const signup: ServerEvent = {
  event: "user_signed_up",
  id: "signup:usr_1",
  distinctId: "usr_1",
  userId: "usr_1",
  props: {},
};

interface LogLine {
  readonly level: string;
  readonly message: ReadonlyArray<unknown>;
}

/** Runs one capture with a logger that records every line. */
const run = async (config: DataflareCaptureConfig, event = signup) => {
  const logs: Array<LogLine> = [];
  const logger = Logger.make(({ logLevel, message }) => {
    logs.push({
      level: logLevel,
      message: Array.isArray(message) ? message : [message],
    });
  });
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(DataflareCapture.layer(config), Logger.layer([logger])),
  );
  try {
    await runtime.runPromise(
      Effect.flatMap(DataflareCapture, (dataflare) => dataflare.capture(event)),
    );
  } finally {
    await runtime.dispose();
  }
  return logs;
};

const recordingBinding = (
  respond: () => Promise<Response> = async () =>
    new Response(null, { status: 202 }),
): DataflareBinding & { requests: Array<Request> } => {
  const requests: Array<Request> = [];
  return {
    requests,
    fetch: (request) => {
      requests.push(request);
      return respond();
    },
  };
};

describe("dataflareMode", () => {
  it("prefers the binding, then the host, and needs a project", () => {
    const binding = recordingBinding();
    expect(
      dataflareMode({
        project: "acme",
        host: undefined,
        binding: () => binding,
      }),
    ).toBe("binding");
    expect(
      dataflareMode({
        project: "acme",
        host: "https://observe.example",
        binding: () => undefined,
      }),
    ).toBe("direct");
    expect(dataflareMode({ project: "acme", host: undefined })).toBe(
      "disabled",
    );
    expect(
      dataflareMode({
        project: undefined,
        host: "https://observe.example",
        binding: () => binding,
      }),
    ).toBe("disabled");
    expect(
      dataflareMode({ project: " ", host: "https://observe.example" }),
    ).toBe("disabled");
  });
});

describe("capture", () => {
  it("posts the event through the binding", async () => {
    const binding = recordingBinding();
    const logs = await run({
      project: "acme",
      host: undefined,
      binding: () => binding,
      now: () => 1_700_000_000_000,
    });
    expect(logs).toEqual([]);
    expect(binding.requests).toHaveLength(1);
    const request = binding.requests[0];
    expect(request?.method).toBe("POST");
    expect(new URL(request?.url ?? "").pathname).toBe("/e");
    await expect(request?.json()).resolves.toEqual(
      capturePayload("acme", signup, 1_700_000_000_000),
    );
    expect(capturePayload("acme", signup, 1).events[0]).toMatchObject({
      id: "signup:usr_1",
      event: "user_signed_up",
      distinct_id: "usr_1",
      user_id: "usr_1",
      props: {},
    });
  });

  it("posts to DATAFLARE_HOST/e when there is no binding", async () => {
    const sent: Array<Request> = [];
    const logs = await run({
      project: "acme",
      host: "https://observe.example/",
      binding: () => undefined,
      fetch: async (request) => {
        sent.push(request);
        return new Response(null, { status: 200 });
      },
    });
    expect(logs).toEqual([]);
    expect(sent.map((request) => request.url)).toEqual([
      "https://observe.example/e",
    ]);
    const body = await sent[0]?.json();
    expect(body).toMatchObject({ project: "acme" });
  });

  it("sends nothing when the project or the destination is unset", async () => {
    const sent: Array<Request> = [];
    const fetch = async (request: Request) => {
      sent.push(request);
      return new Response(null, { status: 200 });
    };
    const binding = recordingBinding();
    expect(
      await run({
        project: undefined,
        host: "https://observe.example",
        binding: () => binding,
        fetch,
      }),
    ).toEqual([]);
    expect(await run({ project: "acme", host: undefined, fetch })).toEqual([]);
    expect(sent).toEqual([]);
    expect(binding.requests).toEqual([]);
  });
});

describe("a failed capture", () => {
  const warning = (logs: ReadonlyArray<LogLine>) => {
    expect(logs).toHaveLength(1);
    expect(logs[0]?.level).toBe("Warn");
    expect(logs[0]?.message[0]).toBe("dataflare.capture_failed");
    const fields = logs[0]?.message[1];
    // Never the props, the event id or the person.
    expect(JSON.stringify(fields)).not.toContain("usr_1");
    return fields;
  };

  it("logs binding_missing when the binding is gone at send time", async () => {
    const binding = recordingBinding();
    let present = true;
    const config: DataflareCaptureConfig = {
      project: "acme",
      host: undefined,
      binding: () => (present ? binding : undefined),
    };
    const logs: Array<LogLine> = [];
    const logger = Logger.make(({ logLevel, message }) => {
      logs.push({
        level: logLevel,
        message: Array.isArray(message) ? message : [message],
      });
    });
    const runtime = ManagedRuntime.make(
      Layer.mergeAll(DataflareCapture.layer(config), Logger.layer([logger])),
    );
    try {
      await runtime.runPromise(
        Effect.flatMap(DataflareCapture, (d) =>
          Effect.sync(() => expect(d.mode).toBe("binding")),
        ),
      );
      present = false;
      await runtime.runPromise(
        Effect.flatMap(DataflareCapture, (d) => d.capture(signup)),
      );
    } finally {
      await runtime.dispose();
    }
    expect(warning(logs)).toEqual({
      event: "user_signed_up",
      reason: "binding_missing",
      status: null,
    });
  });

  it("logs fetch_failed when the fetch rejects", async () => {
    const binding = recordingBinding(() =>
      Promise.reject(new Error("network down")),
    );
    const logs = await run({
      project: "acme",
      host: undefined,
      binding: () => binding,
    });
    expect(warning(logs)).toEqual({
      event: "user_signed_up",
      reason: "fetch_failed",
      status: null,
    });
  });

  it("logs http_error with the status on a non-2xx, without retrying", async () => {
    const sent: Array<Request> = [];
    const logs = await run({
      project: "acme",
      host: "https://observe.example",
      fetch: async (request) => {
        sent.push(request);
        return new Response("nope", { status: 503 });
      },
    });
    expect(sent).toHaveLength(1);
    expect(warning(logs)).toEqual({
      event: "user_signed_up",
      reason: "http_error",
      status: 503,
    });
  });
});
