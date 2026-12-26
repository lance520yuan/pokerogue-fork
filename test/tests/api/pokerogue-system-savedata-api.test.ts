import { PokerogueSystemSavedataApi } from "#api/system-savedata-api";
import { initServerForApiTests } from "#test/setup/test-file-initialization";
import { getApiBaseUrl } from "#test/utils/test-utils";
import type {
  GetSystemSavedataRequest,
  UpdateSystemSavedataRequest,
  VerifySystemSavedataRequest,
  VerifySystemSavedataResponse,
} from "#types/api";
import type { SystemSaveData } from "#types/save-data";
import { HttpResponse, http } from "msw";
import type { SetupServer } from "msw/node";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const apiBase = getApiBaseUrl();
const systemSavedataApi = new PokerogueSystemSavedataApi(getApiBaseUrl());

let server: SetupServer;

beforeAll(async () => {
  server = await initServerForApiTests();
});

afterEach(() => {
  server.resetHandlers();
});

describe("Pokerogue System Savedata API", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn");
  });

  describe("Dream partner", () => {
    it("requests a preview in the correct slot without claiming it", async () => {
      let payload: unknown;
      server.use(
        http.post(`${apiBase}/dream/preview`, async ({ request }) => {
          payload = await request.json();
          return HttpResponse.json({ dreamPartnerId: 133 });
        }),
      );
      expect(await systemSavedataApi.previewDreamPartner([0, 0, 2], 1, "test-session")).toBe(133);
      expect(payload).toEqual({ answers: [0, 0, 2], slot: 1, clientSessionId: "test-session" });
    });

    it("confirms the displayed species in its original slot", async () => {
      let payload: unknown;
      server.use(
        http.post(`${apiBase}/dream/confirm`, async ({ request }) => {
          payload = await request.json();
          return HttpResponse.json({ dreamPartnerId: 147 });
        }),
      );
      expect(await systemSavedataApi.confirmDreamPartner(147, 2, "test-session")).toBe(147);
      expect(payload).toEqual({ dreamPartnerId: 147, slot: 2, clientSessionId: "test-session" });
      server.use(http.post(`${apiBase}/dream/confirm`, () => HttpResponse.json({ error: "expired" }, { status: 409 })));
      await expect(systemSavedataApi.confirmDreamPartner(147, 2, "test-session")).rejects.toThrow("expired");
    });

    it("distinguishes a missing first save from an out-of-date session", async () => {
      const conflict = (error: string) =>
        http.post(`${apiBase}/dream/preview`, () => HttpResponse.json({ error }, { status: 409 }));
      server.use(conflict("save does not exist"));
      expect(await systemSavedataApi.previewDreamPartner([0, 0, 2], 1, "new")).toBeNull();
      server.use(conflict("session out of date"));
      await expect(systemSavedataApi.previewDreamPartner([0, 0, 2], 1, "old")).rejects.toThrow("session out of date");
    });
  });

  describe("Get", () => {
    const params: GetSystemSavedataRequest = {
      clientSessionId: "test-session-id",
    };

    it("should return system-savedata string on SUCCESS", async () => {
      server.use(http.get(`${apiBase}/savedata/system/get`, () => HttpResponse.text("TEST SYSTEM SAVEDATA")));

      const savedata = await systemSavedataApi.get(params);

      expect(savedata).toBe("TEST SYSTEM SAVEDATA");
    });

    it("should return null and report a warning on ERROR", async () => {
      server.use(http.get(`${apiBase}/savedata/system/get`, () => HttpResponse.error()));

      const savedata = await systemSavedataApi.get(params);

      expect(savedata).toBeNull();
      expect(console.warn).toHaveBeenCalledWith("Could not get system savedata!", expect.any(Error));
    });
  });

  describe("Verify", () => {
    const params: VerifySystemSavedataRequest = {
      clientSessionId: "test-session-id",
    };

    it("should return null on SUCCESS", async () => {
      server.use(
        http.get(`${apiBase}/savedata/system/verify`, () =>
          HttpResponse.json<VerifySystemSavedataResponse>({
            systemData: {
              trainerId: 123456789,
            } as SystemSaveData,
            valid: true,
          }),
        ),
      );

      const savedata = await systemSavedataApi.verify(params);

      expect(savedata).toBeNull();
    });

    it("should return system-savedata and report a warning on FAILURE", async () => {
      server.use(
        http.get(`${apiBase}/savedata/system/verify`, () =>
          HttpResponse.json<VerifySystemSavedataResponse>({
            systemData: {
              trainerId: 123456789,
            } as SystemSaveData,
            valid: false,
          }),
        ),
      );

      const savedata = await systemSavedataApi.verify(params);

      expect(savedata?.trainerId).toBe(123456789);
      expect(console.warn).toHaveBeenCalledWith("Invalid system savedata!");
    });
  });

  describe("Update", () => {
    const params: UpdateSystemSavedataRequest = {
      clientSessionId: "test-session-id",
      secretId: 9876543321,
      trainerId: 123456789,
    };

    it("should return an empty string on SUCCESS", async () => {
      server.use(http.post(`${apiBase}/savedata/system/update`, () => HttpResponse.text(null)));

      const error = await systemSavedataApi.update(params, "UPDATED SYSTEM SAVEDATA");

      expect(error).toBe("");
    });

    it("should return an error string on FAILURE", async () => {
      server.use(http.post(`${apiBase}/savedata/system/update`, () => HttpResponse.text("Failed to update!")));

      const error = await systemSavedataApi.update(params, "UPDATED SYSTEM SAVEDATA");

      expect(error).toBe("Failed to update!");
    });

    it("should return 'Unknown Error' and report a warning on ERROR", async () => {
      server.use(http.post(`${apiBase}/savedata/system/update`, () => HttpResponse.error()));

      const error = await systemSavedataApi.update(params, "UPDATED SYSTEM SAVEDATA");

      expect(error).toBe("Unknown Error");
      expect(console.warn).toHaveBeenCalledWith("Could not update system savedata!", expect.any(Error));
    });
  });
});
