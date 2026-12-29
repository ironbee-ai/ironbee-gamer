/** The page shown, kept in the address after `#`. */

export interface Route { page: "home" | "library" | "game" | "activity" | "settings"; id?: string; tab?: string; item?: string }

export function readRoute(): Route {
    const [page, id, tab, item]: Array<string | undefined> = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
    if (page === "game" && id) {
        return { page, id, tab: tab || "overview", item };
    }
    return page === "library" || page === "activity" || page === "settings" ? { page } : { page: "home" };
}
export const href = (r: Route): string => `#/${[r.page === "home" ? "" : r.page, r.id, r.tab, r.item].filter((x: string | undefined): x is string => Boolean(x)).map(encodeURIComponent).join("/")}`;
export const go = (r: Route): void => {
    location.hash = href(r);
};
