import { describe, it, expect, vi, afterEach } from "vitest";
import { sendTextMessage } from "../modules/_beta/whatsapp/graph-api.js";

const reply = (status, body) => new Response(JSON.stringify(body), { status });
const notAllowed = () => reply(400, { error: { code: 131030 } });
const accepted = () => reply(200, { messages: [{ id: "wamid.1" }] });

const send = (to) =>
  sendTextMessage({ phoneNumberId: "1", to, text: "hola", token: "t", apiVersion: "v21.0" });
const recipients = (fetchMock) => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).to);

afterEach(() => vi.unstubAllGlobals());

describe("sendTextMessage: móviles argentinos en la lista del número de prueba", () => {
  it("manda una sola vez si Meta acepta el wa_id", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(accepted());
    vi.stubGlobal("fetch", fetchMock);

    expect(await send("5492641234567")).toBe(true);
    expect(recipients(fetchMock)).toEqual(["5492641234567"]);
  });

  it.each([
    ["5492641234567", "54264151234567"],
    ["5491112345678", "54111512345678"],
  ])("si %s no está autorizado reintenta con el 15", async (waId, withPrefix) => {
    const fetchMock = vi.fn().mockResolvedValueOnce(notAllowed()).mockResolvedValueOnce(accepted());
    vi.stubGlobal("fetch", fetchMock);

    expect(await send(waId)).toBe(true);
    expect(recipients(fetchMock)).toEqual([waId, withPrefix]);
  });

  it("no reintenta con otro error ni con números de otro país", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(reply(401, { error: { code: 190 } }))
      .mockResolvedValueOnce(notAllowed());
    vi.stubGlobal("fetch", fetchMock);

    expect(await send("5492641234567")).toBe(false);
    expect(await send("5511912345678")).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
