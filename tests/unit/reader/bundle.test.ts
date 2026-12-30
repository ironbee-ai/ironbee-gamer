/** What is read of a page's scripts without running them: a build's own game code, the globals it sets, the options of its address. */

import { addressOptions, CodePart, Found, gameCode, GameCode, globalsSet, isLibraryFile, layOut } from "../../../src/reader/bundle";

const names: (found: Found[]) => string[] = (found: Found[]): string[] => found.map((f: Found): string => f.name);

/** A renderer's code as a bundler leaves it: one long line of shaders and graphics calls. */
const ENGINE: string = "class a{bind(){this.gl.bindTexture(3553,this.t);this.isBufferGeometry=!0;this.uniforms={mipmaps:1}}}const s=`precision highp float;attribute vec3 p;varying vec2 v;uniform mat4 m;`;".repeat(6_000);
const GAME: string = 'function u(){if(k.has("ArrowLeft"))r.x-=r.speed;if(r.crashed)restart();score+=r.speed;traffic.forEach(h);localStorage.setItem("best",score)}'.repeat(500);

describe("a build laid out to be read", (): void => {
    it("breaks a build's long line where the code allows, loses nothing, and leaves a person's lines alone", (): void => {
        const laid: string = layOut(GAME);
        expect(laid.replace(/\n/g, "")).toBe(GAME);
        expect(Math.max(...laid.split("\n").map((l: string): number => l.length))).toBeLessThanOrEqual(1_000);
        expect(layOut("var a = 1;\nvar b = 2;\n")).toBe("var a = 1;\nvar b = 2;\n");
        // Nothing to break it at: cut all the same.
        expect(Math.max(...layOut("x".repeat(5_000)).split("\n").map((l: string): number => l.length))).toBeLessThanOrEqual(1_000);
    });
});

describe("the game's own part of a build", (): void => {
    it("is found behind the engine it was bundled with, in the build's order, each part small enough for one read", (): void => {
        const code: GameCode = gameCode(ENGINE + GAME);
        const text: string = code.parts.map((p: CodePart): string => p.text).join("\n").replace(/\n/g, "");
        expect(code.parts.length).toBeLessThan(code.of / 2);
        expect(code.parts.at(-1)!.at).toBe(code.of);
        expect(text).toContain(GAME.slice(-20_000));
        expect(code.parts.every((p: CodePart): boolean => p.text.length <= 41_000)).toBe(true);
        expect(code.parts.at(-1)!.words.join(" ")).toMatch(/speed \d+/);
    });

    it("is found whatever kind of game it is: a shooter, a card game, a puzzle, a platformer", (): void => {
        const kinds: string[] = [
            "if(d)bullets.push(shoot(ammo--));enemies.forEach(e=>e.collide(p)&&(health-=e.damage));wave++||boss.spawn();",
            "deck.pop();turn=turn?0:1;player.cards.push(c);if(points>21)lose();el.textContent=round;",
            "onpointerdown=swap;board[i]=tile;moves++;if(solved(board))win();combo*=2;level++;",
            "if(keyCode==32)jump();coins+=pickup(x);if(hit(spike))lives--,respawn(checkpoint);timer--;",
        ];
        for (const kind of kinds) {
            const code: GameCode = gameCode(ENGINE + kind.repeat(900) + ENGINE);
            expect(code.parts.some((p: CodePart): boolean => p.text.replace(/\n/g, "").includes(kind))).toBe(true);
            expect(code.parts.length).toBeLessThan(code.of / 2);
        }
    });

    it("keeps the build's first part, where webpack writes the entry module, and its last, whatever their words", (): void => {
        const entry: string = "const Menu = need(1); let scene = new Menu(); location.href = 'game.html';\n";
        const code: GameCode = gameCode(entry + ENGINE + GAME + ENGINE);
        expect(code.parts[0].at).toBe(1);
        expect(code.parts[0].text).toContain("game.html");
        expect(code.parts.at(-1)!.at).toBe(code.of);
    });

    it("is none in an engine alone, and never more than asked for", (): void => {
        expect(gameCode(ENGINE).parts).toEqual([]);
        expect(gameCode("x".repeat(700_000)).parts).toEqual([]);
        const code: GameCode = gameCode(GAME.repeat(20), 100_000);
        expect(code.parts.reduce((sum: number, p: CodePart): number => sum + p.text.length, 0)).toBeLessThanOrEqual(100_000);
        expect(code.parts.length).toBeGreaterThan(0);
    });

    it("is not looked for in an engine by its file name; a game's build is no engine by its name", (): void => {
        for (const url of ["https://a.test/pixi.min.js", "https://a.test/lib/three.module.min.js?v=2", "phaser-3.80.1.min.js", "https://a.test/matter.js"]) {
            expect(isLibraryFile(url)).toBe(true);
        }
        for (const url of ["https://a.test/assets/index-6wAyKL81.js", "https://a.test/three-lanes.js", "https://a.test/game.js"]) {
            expect(isLibraryFile(url)).toBe(false);
        }
    });
});

describe("what the code says of the page", (): void => {
    it("names the options read from the address: straight, through a name, by a search of the text", (): void => {
        const found: Found[] = addressOptions('boot(),new URLSearchParams(location.search).has("test")&&(window.V={game:g});');
        expect(names(found)).toEqual(["test"]);
        expect(found[0].code).toContain("window.V={game:g}");
        expect(names(addressOptions("const q = new URLSearchParams(window.location.search); if (q.get('debug') === '1') { a(); } q.has(`nofilm`);"))).toEqual(["debug", "nofilm"]);
        expect(names(addressOptions('new URL(location.href).searchParams.get("seed")'))).toEqual(["seed"]);
        expect(names(addressOptions('if (location.search.includes("?dev")) { b(); } if (/[?&]cheat/.test(location.search)) { c(); }')).sort()).toEqual(["cheat", "dev"]);
        // A map's keys are no options, nor is a name used again far from the address.
        expect(addressOptions('m.has("test"); m.get("debug")')).toEqual([]);
        expect(names(addressOptions(`const q=new URLSearchParams(location.search);q.has("a");${" ".repeat(5_000)}q.get("velocity")`))).toEqual(["a"]);
    });

    it("names the page globals the code sets, not those it reads, nor its event handlers", (): void => {
        const code: string = "window.GAME = game; if (window.other === 1) { f(); } globalThis.__state={}; window.onload = () => 1; my.window.no = 2; self.x => 1;";
        expect(names(globalsSet(code))).toEqual(["GAME", "__state"]);
    });
});
