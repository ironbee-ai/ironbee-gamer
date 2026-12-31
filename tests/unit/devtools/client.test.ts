/** The daemon's client against a stand-in daemon: what is asked for again, and what is not. */

import { DevtoolsClient } from "../../../src/devtools/client";

import { createServer, IncomingMessage, Server, ServerResponse } from "http";
import { AddressInfo } from "net";

describe("opening a game", (): void => {
    let server: Server;
    let calls: number;
    let answers: Array<Record<string, unknown>>;

    beforeEach(async (): Promise<void> => {
        calls = 0;
        server = createServer((request: IncomingMessage, response: ServerResponse): void => {
            request.resume();
            response.setHeader("content-type", "application/json");
            response.end(JSON.stringify(answers[Math.min(calls++, answers.length - 1)]));
        });
        await new Promise<void>((resolve: () => void): void => void server.listen(0, "127.0.0.1", resolve));
    });

    afterEach(async (): Promise<void> => {
        await new Promise<void>((resolve: () => void): void => void server.close((): void => resolve()));
    });

    const client = (): DevtoolsClient => new DevtoolsClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    const failed = (message: string): Record<string, unknown> => ({ toolError: { message } });
    const slow: Record<string, unknown> = failed("page.goto: Timeout 45000ms exceeded.");

    it("asks once more for a page that did not come in time", async (): Promise<void> => {
        answers = [slow, { toolOutput: { url: "https://game.test/", title: "Game" } }];
        await expect(client().open({ url: "https://game.test/", adapters: [] })).resolves.toMatchObject({ title: "Game" });
        expect(calls).toBe(2);
    });

    it("asks once more when the browser lost its connection to the page's server", async (): Promise<void> => {
        answers = [failed("page.goto: net::ERR_SOCKET_NOT_CONNECTED at https://game.test/"), { toolOutput: { url: "https://game.test/", title: "Game" } }];
        await expect(client().open({ url: "https://game.test/", adapters: [] })).resolves.toMatchObject({ title: "Game" });
    });

    it("gives up when it does not come then either, and at once when the page is not the trouble", async (): Promise<void> => {
        answers = [slow];
        await expect(client().open({ url: "https://game.test/", adapters: [] })).rejects.toThrow(/Timeout 45000ms/);
        expect(calls).toBe(2);
        answers = [failed("the read expression is no JavaScript")];
        await expect(client().open({ url: "https://game.test/", adapters: [] })).rejects.toThrow(/no JavaScript/);
        expect(calls).toBe(3);
    });
});
