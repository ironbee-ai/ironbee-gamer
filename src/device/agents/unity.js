/*
 * The Unity reader: a Frida agent in an IL2CPP game's process (bundled with frida-il2cpp-bridge by scripts/build.js into
 * dist/device/agents/unity.js). It reads the game's own objects — what a page reader reads of a page: every live instance
 * of the game's own MonoBehaviour classes (Assembly-CSharp), where its GameObject is (transform.position), and its
 * fields that are plain values (numbers, booleans, short strings, enums, Vector2/3). On Unity's main thread
 * (Il2Cpp.mainThread.schedule), where a component's transform may be asked; the frames still run with the clock held.
 */
import "frida-il2cpp-bridge";

/** At most this many objects in a reading, and this many fields an object: a state is a few dozen fields. */
const MAX_OBJECTS = 120;
const MAX_FIELDS = 24;
const MAX_STRING = 60;

let game = null;

/** The game's own MonoBehaviour classes (and their MonoBehaviour base classes in the same assembly). */
function gameClasses() {
    if (game) {
        return game;
    }
    const image = Il2Cpp.domain.assembly("Assembly-CSharp").image;
    const behaviour = Il2Cpp.domain.assembly("UnityEngine.CoreModule").image.class("UnityEngine.MonoBehaviour");
    game = image.classes.filter((k) => !k.isAbstract && !k.isGeneric && behaviour.isAssignableFrom(k));
    return game;
}

function round(v) {
    return Math.round(v * 1000) / 1000;
}

/** A field's value when it is a plain one: a number, a boolean, a short string, an enum, a Vector2/3; else undefined. */
function plain(field, object) {
    const type = field.type;
    const name = type.name;
    try {
        if (type.isEnum || type.class.isEnum) {
            return Number(object.field(field.name).value.field("value__").value);
        }
        switch (name) {
            case "System.Boolean":
                return Boolean(object.field(field.name).value);
            case "System.Single":
            case "System.Double":
                return round(Number(object.field(field.name).value));
            case "System.Int32":
            case "System.UInt32":
            case "System.Int16":
            case "System.UInt16":
            case "System.Byte":
            case "System.SByte":
                return Number(object.field(field.name).value);
            case "System.Int64":
            case "System.UInt64":
                return Number(object.field(field.name).value.toString());
            case "System.String": {
                const s = object.field(field.name).value;
                return s && !s.isNull() ? String(s.content ?? "").slice(0, MAX_STRING) : null;
            }
            case "UnityEngine.Vector2":
            case "UnityEngine.Vector3": {
                const v = object.field(field.name).value;
                const out = [round(v.field("x").value), round(v.field("y").value)];
                if (name === "UnityEngine.Vector3") {
                    out.push(round(v.field("z").value));
                }
                return out;
            }
            default:
                return undefined;
        }
    } catch (e) {
        return undefined;
    }
}

function read(object) {
    const entry = { class: object.class.name };
    try {
        const go = object.method("get_gameObject").invoke();
        entry.name = String(go.method("get_name").invoke().content ?? "");
        entry.active = Boolean(go.method("get_activeInHierarchy").invoke());
        const p = object.method("get_transform").invoke().method("get_position").invoke();
        entry.pos = [round(p.field("x").value), round(p.field("y").value), round(p.field("z").value)];
    } catch (e) {
        // A component whose GameObject is gone (destroyed this frame): its fields still say what they hold.
    }
    const fields = {};
    let n = 0;
    for (let k = object.class; k && k.image.name === "Assembly-CSharp.dll" && n < MAX_FIELDS; k = k.parent) {
        for (const field of k.fields) {
            if (field.isStatic || n >= MAX_FIELDS || field.name.includes("<")) {
                continue;
            }
            const value = plain(field, object);
            if (value !== undefined) {
                fields[field.name] = value;
                n++;
            }
        }
    }
    entry.fields = fields;
    return entry;
}

/**
 * The scene's live instances of a class, as Unity knows them (UnityEngine.Object.FindObjectsByType, else the older
 * FindObjectsOfType): a component is held by Unity's native side, which the IL2CPP heap's walk from its statics
 * (Il2Cpp.gc.choose) does not reach — it found none of Piggy Bash's.
 */
let finder = null;
function instances(klass) {
    if (!finder) {
        const object = Il2Cpp.domain.assembly("UnityEngine.CoreModule").image.class("UnityEngine.Object");
        // Whichever the build kept (Unity strips what the game does not call): (Type, FindObjectsInactive, sort mode),
        // (Type, sort mode), or the older FindObjectsOfType(Type) — inactive objects left out, unsorted (both 0).
        const named = (name, types) =>
            object.methods.find((m) => m.name === name && m.isStatic && m.parameterCount === types.length && m.parameters.every((p, i) => p.type.name === types[i]));
        const three = named("FindObjectsByType", ["System.Type", "UnityEngine.FindObjectsInactive", "UnityEngine.FindObjectsSortMode"]);
        const two = named("FindObjectsByType", ["System.Type", "UnityEngine.FindObjectsSortMode"]);
        const one = named("FindObjectsOfType", ["System.Type"]);
        if (!three && !two && !one) {
            throw new Error("this build of Unity keeps no way to find a scene's objects by their type");
        }
        finder = three ? (type) => three.invoke(type, 0, 0) : two ? (type) => two.invoke(type, 0) : (type) => one.invoke(type);
    }
    const found = finder(klass.type.object);
    const out = [];
    for (let i = 0; found && !found.isNull() && i < found.length; i++) {
        out.push(found.get(i));
    }
    return out;
}

function dump() {
    const objects = [];
    const errors = [];
    for (const klass of gameClasses()) {
        let found = [];
        try {
            found = instances(klass);
        } catch (e) {
            errors.push(`${klass.name}: ${e && e.message ? e.message : e}`);
        }
        for (const object of found) {
            if (objects.length >= MAX_OBJECTS) {
                break;
            }
            objects.push(read(object));
        }
    }
    return errors.length ? { objects, errors: errors.slice(0, 5) } : { objects };
}

/** What the game's classes hold: each class and its plain fields' names and types (for the trainer). */
function classes() {
    return gameClasses().map((k) => ({
        class: k.name,
        fields: k.fields.filter((f) => !f.isStatic && !f.name.includes("<")).map((f) => `${f.name}: ${f.type.name}`).slice(0, 40),
    }));
}

/** A block run with this (Frida's) thread attached to IL2CPP, detached after; `onMain`: on Unity's main thread instead. */
function attached(block, onMain) {
    // An error on the main thread is handed back as a value and thrown here: thrown there, the scheduled call never ended.
    const guarded = () => {
        try {
            return { value: block() };
        } catch (e) {
            return { error: String((e && e.message) || e) };
        }
    };
    return Il2Cpp.perform(() => (onMain ? Il2Cpp.mainThread.schedule(guarded) : guarded()), "free").then((r) => {
        if (r.error !== undefined) {
            throw new Error(r.error);
        }
        return r.value;
    });
}

rpc.exports = {
    async ready() {
        return attached(() => ({ unity: Il2Cpp.unityVersion, classes: gameClasses().length }));
    },
    async dump() {
        return attached(() => dump(), true);
    },
    async classes() {
        return attached(() => classes(), true);
    },
};
