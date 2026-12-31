import { GameBrowser } from "../../../src/devtools/client";
import { DecisionEngine, EngineHealth, EngineImage, EngineKind, Question } from "../../../src/engine";
import { SystemOneResponse } from "../../../src/engine/systemone";
import { JevEngine } from "../../../src/engine/jev";
import { Profile } from "../../../src/game/types";
import { validateProfile } from "../../../src/game/validate";
import { Player } from "../../../src/play/player";
import { fakeGameDefinition, fakeProfile } from "../../helpers/fake-game";

describe("pictures for an engine that takes them", (): void => {
    it("Jev sends them as the request's assets, with the header that turns images on", async (): Promise<void> => {
        const sent: Array<{ headers: Record<string, string>; body: Record<string, any> }> = [];
        const fetchImpl: typeof fetch = (async (_url: string, init: RequestInit): Promise<Response> => {
            sent.push({ headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
            return new Response(JSON.stringify({ answers: { action: { choice: "a", probabilities: { a: 1 }, confidence: 1 } } }), { status: 200 });
        }) as typeof fetch;
        const jev: JevEngine = new JevEngine({ apiKey: "k", fetchImpl });
        expect(jev.seesImages).toBe(true);
        await jev.ask({ game: { x: 1 }, screen: "ref-1" }, {}, [{ ref: "ref-1", png: Buffer.from([1, 2, 3]) }]);
        expect(sent[0].headers["TypeSafe-Danger-Zone-Images"]).toBe("true");
        expect(sent[0].body.assets).toEqual({ "ref-1": { type: "image", format: "png", data_base64: "AQID" } });
        await jev.ask({ game: { x: 1 } }, {});
        expect(sent[1].headers["TypeSafe-Danger-Zone-Images"]).toBeUndefined();
        expect(sent[1].body.assets).toBeUndefined();
    });

    it("a profile that shows the screen hands it to an engine that sees images, named in the state; not to the others", async (): Promise<void> => {
        const asked: Array<{ state: any; questions: Record<string, Question>; images?: EngineImage[] }> = [];
        const engine = (seesImages: boolean): DecisionEngine => ({
            kind: EngineKind.JEV,
            label: "fake",
            seesImages,
            ask: async (state: unknown, questions: Record<string, Question>, images?: EngineImage[]): Promise<SystemOneResponse> => {
                asked.push({ state, questions, ...(images ? { images } : {}) });
                return { answers: { action: { choice: "JUMP", probabilities: { JUMP: 1, NOOP: 0 }, confidence: 1 } } };
            },
            health: async (): Promise<EngineHealth> => ({ ok: true, detail: "" }),
        });
        const browser = { screenImage: async (width: number): Promise<Buffer> => Buffer.from(`png ${width}`) } as unknown as GameBrowser;
        const profile: Profile = fakeProfile({ screen: { width: 360 } });
        await new Player(browser, engine(true)).decide(fakeGameDefinition(), profile, { dx: 5 });
        expect(asked[0].state.game).toEqual({ dx: 5 });
        expect(asked[0].state.screen).toMatch(/^ibgamer-screen-/);
        expect(asked[0].images).toEqual([{ ref: asked[0].state.screen, png: Buffer.from("png 360") }]);
        expect(asked[0].questions.action.instructions).toMatchObject({ instructions: expect.stringContaining("`screen` is the game's screen") });
        await new Player(browser, engine(false)).decide(fakeGameDefinition(), profile, { dx: 5 });
        expect(asked[1].state).toEqual({ game: { dx: 5 } });
        expect(asked[1].images).toBeUndefined();
        await new Player(browser, engine(true)).decide(fakeGameDefinition(), fakeProfile(), { dx: 5 });
        expect(asked[2].state).toEqual({ game: { dx: 5 } });
    });

    it("is between 280 and 1568 pixels across, what Jev takes", (): void => {
        expect(validateProfile({ ...fakeProfile(), screen: { width: 360 } }).screen).toEqual({ width: 360 });
        expect((): unknown => validateProfile({ ...fakeProfile(), screen: { width: 200 } })).toThrow(/screen\.width/);
        expect((): unknown => validateProfile({ ...fakeProfile(), screen: { width: 2000 } })).toThrow(/screen\.width/);
    });
});
