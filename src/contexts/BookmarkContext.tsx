import { createContext, type ReactNode, useCallback, useContext, useState } from "react";
import { trackBookmarkCycle, trackBookmarkRemove } from "../utils/analytics";

export type BookmarkStatus = "want_to_go" | "activated";

interface Bookmark {
  status: BookmarkStatus;
  savedAt: string;
}

export type BookmarkStore = Record<string, Bookmark>;

const STORAGE_KEY = "sota-bookmarks";

const CYCLE_ORDER: (BookmarkStatus | null)[] = [null, "want_to_go", "activated"];

function isValidBookmarkStore(data: unknown): data is BookmarkStore {
  if (typeof data !== "object" || data === null) return false;
  return Object.entries(data).every(([, v]) => {
    if (typeof v !== "object" || v === null) return false;
    const bookmark = v as Record<string, unknown>;
    return (
      (bookmark.status === "want_to_go" || bookmark.status === "activated") &&
      typeof bookmark.savedAt === "string"
    );
  });
}

function readFromStorage(): BookmarkStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return isValidBookmarkStore(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeToStorage(store: BookmarkStore): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Silently fail (e.g. storage quota exceeded in private browsing)
  }
}

/** The store with `ref` set to `status` (removed for null), keeping its first save time. */
function withStatus(
  store: BookmarkStore,
  ref: string,
  status: BookmarkStatus | null,
): BookmarkStore {
  const { [ref]: previous, ...rest } = store;
  if (status === null) return rest;
  return {
    ...store,
    [ref]: { status, savedAt: previous?.savedAt ?? new Date().toISOString() },
  };
}

interface BookmarkContextValue {
  bookmarks: BookmarkStore;
  getStatus: (ref: string) => BookmarkStatus | null;
  cycleBookmark: (ref: string) => void;
  removeBookmark: (ref: string) => void;
  setBookmark: (ref: string, status: BookmarkStatus | null) => void;
  bookmarkCount: number;
}

const BookmarkContext = createContext<BookmarkContextValue | null>(null);

export function BookmarkProvider({ children }: { children: ReactNode }) {
  const [bookmarks, setBookmarks] = useState<BookmarkStore>(() => readFromStorage());

  const getStatus = useCallback(
    (ref: string): BookmarkStatus | null => bookmarks[ref]?.status ?? null,
    [bookmarks],
  );

  const cycleBookmark = useCallback((ref: string) => {
    setBookmarks((prev) => {
      const current = prev[ref]?.status ?? null;
      const currentIndex = CYCLE_ORDER.indexOf(current);
      const nextStatus = CYCLE_ORDER[(currentIndex + 1) % CYCLE_ORDER.length];
      const next = withStatus(prev, ref, nextStatus);
      trackBookmarkCycle(ref, current, nextStatus);
      writeToStorage(next);
      return next;
    });
  }, []);

  const setBookmark = useCallback((ref: string, status: BookmarkStatus | null) => {
    setBookmarks((prev) => {
      const next = withStatus(prev, ref, status);
      writeToStorage(next);
      return next;
    });
  }, []);

  const removeBookmark = useCallback((ref: string) => {
    setBookmarks((prev) => {
      trackBookmarkRemove(ref, prev[ref]?.status ?? null);
      const { [ref]: _, ...next } = prev;
      writeToStorage(next);
      return next;
    });
  }, []);

  const bookmarkCount = Object.keys(bookmarks).length;

  return (
    <BookmarkContext.Provider
      value={{ bookmarks, getStatus, cycleBookmark, removeBookmark, setBookmark, bookmarkCount }}
    >
      {children}
    </BookmarkContext.Provider>
  );
}

export function useBookmarks(): BookmarkContextValue {
  const ctx = useContext(BookmarkContext);
  if (!ctx) throw new Error("useBookmarks must be used within BookmarkProvider");
  return ctx;
}
