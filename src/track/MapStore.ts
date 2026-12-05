import type { MapDefinition } from '../core/types';
import { parseMap, validateMap } from './MapFormat';

const STORAGE_KEY = 'slotcar.maps.v1';

/** Local library of custom maps backed by localStorage. */
export class MapStore {
  private maps: MapDefinition[];

  constructor() {
    this.maps = this.load();
  }

  private load(): MapDefinition[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map((item) => validateMap(item))
        .filter((r) => r.ok && r.map)
        .map((r) => r.map!);
    } catch {
      return [];
    }
  }

  private persist(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.maps));
    } catch (err) {
      console.warn('Could not save maps to localStorage', err);
      // Tell the player instead of silently losing the track they just
      // "saved"; the editor/menu offers JSON export as the way out.
      const quota = err instanceof DOMException
        && (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED');
      throw new Error(quota
        ? 'Browser storage is full, so the track was not saved. Export it as a JSON file instead.'
        : 'The browser blocked local storage, so the track was not saved. Export it as a JSON file instead.');
    }
  }

  list(): MapDefinition[] {
    return [...this.maps];
  }

  get(id: string): MapDefinition | undefined {
    return this.maps.find((m) => m.id === id);
  }

  save(map: MapDefinition): void {
    const result = validateMap(map);
    if (!result.ok || !result.map) throw new Error(result.errors.join('; '));
    const index = this.maps.findIndex((m) => m.id === result.map!.id);
    if (index >= 0) this.maps[index] = result.map;
    else this.maps.push(result.map);
    this.persist();
  }

  remove(id: string): void {
    this.maps = this.maps.filter((m) => m.id !== id);
    this.persist();
  }

  import(text: string): MapDefinition {
    const result = parseMap(text);
    if (!result.ok || !result.map) throw new Error(result.errors.join('; '));
    // Imported maps get a fresh id so they can coexist with the original.
    const imported: MapDefinition = { ...result.map, id: `import_${Date.now().toString(36)}` };
    this.save(imported);
    return imported;
  }
}
