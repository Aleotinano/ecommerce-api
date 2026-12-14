import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const { DEFAULTS } = await import("../config.js");
const { geminiProvider } = await import("../shared/llm/providers/gemini.js");

const geminiResponse = (parts, usageMetadata) => ({
  ok: true,
  json: async () => ({ candidates: [{ content: { parts } }], usageMetadata }),
});

let fetchMock;
const sentBody = (call = 0) => JSON.parse(fetchMock.mock.calls[call][1].body);

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(DEFAULTS.LLM.GEMINI, "API_KEY", "get").mockReturnValue("clave-de-test");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("geminiProvider.runTurn", () => {
  it("devuelve la firma de cada llamada a tool y la reenvía en el turno siguiente", async () => {
    fetchMock.mockResolvedValueOnce(
      geminiResponse([
        { functionCall: { name: "searchProducts", args: { query: "oreo" } }, thoughtSignature: "firma-1" },
      ])
    );

    const turn = await geminiProvider.runTurn({
      system: "sys",
      messages: [{ role: "user", content: "oreo" }],
      tools: [],
    });
    expect(turn.toolCalls).toEqual([
      { name: "searchProducts", args: { query: "oreo" }, thoughtSignature: "firma-1" },
    ]);

    fetchMock.mockResolvedValueOnce(geminiResponse([{ text: "Hay oreo" }]));
    await geminiProvider.runTurn({
      system: "sys",
      messages: [
        { role: "user", content: "oreo" },
        { role: "assistant", toolCalls: turn.toolCalls },
        { role: "tool", results: [{ name: "searchProducts", response: { productos: [] } }] },
      ],
      tools: [],
    });

    const modelTurn = sentBody(1).contents.find((c) => c.role === "model");
    expect(modelTurn.parts[0]).toEqual({
      functionCall: { name: "searchProducts", args: { query: "oreo" } },
      thoughtSignature: "firma-1",
    });
  });

  it("cuenta el pensamiento como salida", async () => {
    fetchMock.mockResolvedValueOnce(
      geminiResponse([{ text: "hola" }], {
        promptTokenCount: 1000,
        candidatesTokenCount: 40,
        thoughtsTokenCount: 200,
      })
    );

    const turn = await geminiProvider.runTurn({ system: "s", messages: [{ role: "user", content: "hola" }] });

    expect(turn.usage).toEqual({ inputTokens: 1000, outputTokens: 240 });
  });

  it("traduce los enum del esquema y manda el presupuesto de pensamiento si está definido", async () => {
    vi.spyOn(DEFAULTS.LLM.GEMINI, "THINKING_BUDGET", "get").mockReturnValue(0);
    fetchMock.mockResolvedValueOnce(geminiResponse([{ text: "ok" }]));

    await geminiProvider.runTurn({
      system: "s",
      messages: [{ role: "user", content: "x" }],
      tools: [
        {
          name: "createDraftOrder",
          description: "d",
          parameters: {
            type: "object",
            properties: { paymentMethod: { type: "string", enum: ["CASH", "TRANSFER"] } },
          },
        },
      ],
    });

    const body = sentBody();
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
    expect(body.tools[0].functionDeclarations[0].parameters.properties.paymentMethod).toEqual({
      type: "STRING",
      enum: ["CASH", "TRANSFER"],
    });
  });
});
