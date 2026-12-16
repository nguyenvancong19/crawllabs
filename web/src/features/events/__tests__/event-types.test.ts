import { describe, expect, it } from "vitest";

import { parseEventData } from "../event-types";

describe("parseEventData", () => {
  it("parses a known event and takes the type from the event name", () => {
    expect(parseEventData("run.progress", '{"run_id":3,"progress":{}}')).toMatchObject({ type: "run.progress", run_id: 3 });
  });

  it("falls back to the payload type for unnamed messages", () => {
    expect(parseEventData("message", '{"type":"export.ready","export_id":1,"run_id":2}')).toMatchObject({ type: "export.ready" });
  });

  it("rejects malformed JSON, non-objects and unknown types", () => {
    expect(parseEventData("run.progress", "{nope")).toBeNull();
    expect(parseEventData("run.progress", "[1,2]")).toBeNull();
    expect(parseEventData("message", '{"type":"evil.event"}')).toBeNull();
  });
});
