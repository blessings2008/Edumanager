export type OfflineAttendanceStatus = "present" | "absent" | "late" | "excused";
export type OfflineAttendanceRow = {
  session_id: string | null;
  session_status: "draft" | "submitted" | null;
  attendance_date: string;
  student_id: string;
  student_id_number: string;
  admission_number: string;
  first_name: string;
  last_name: string;
  other_names: string | null;
  record_id: string | null;
  attendance_status: OfflineAttendanceStatus | null;
  remarks: string | null;
  updated_at: string | null;
};
export type PendingAttendanceRecord = {
  student_id: string;
  status: OfflineAttendanceStatus | null;
  remarks: string | null;
};
export type PendingAttendanceSync = {
  key: string;
  userId: string;
  schoolId: string;
  classId: string;
  attendanceDate: string;
  submit: boolean;
  records: PendingAttendanceRecord[];
  queuedAt: number;
};
const DATABASE = "edumanager-attendance-offline";
const VERSION = 1;
const CACHE_TTL = 24 * 60 * 60 * 1000;
const STORE_REGISTERS = "registers";
const STORE_QUEUE = "queue";

function registerKey(userId: string, schoolId: string, classId: string, date: string) {
  if (![userId, schoolId, classId, date].every(value => typeof value === "string" && value.trim())) {
    throw new Error("Offline attendance requires a signed-in user, school, class and date.");
  }
  return [userId, schoolId, classId, date].join(":");
}
function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("Offline storage is not available in this browser."));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_REGISTERS)) db.createObjectStore(STORE_REGISTERS, { keyPath: "key" });
      if (!db.objectStoreNames.contains(STORE_QUEUE)) db.createObjectStore(STORE_QUEUE, { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open offline storage."));
    request.onblocked = () => reject(new Error("Offline storage is busy in another tab. Close other EduManager tabs and try again."));
  });
}
async function withStore<T>(storeName: string, mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      const request = action(transaction.objectStore(storeName));
      let result: T | undefined;
      request.onsuccess = () => { result = request.result; };
      request.onerror = () => reject(request.error ?? new Error("Offline storage request failed."));
      transaction.oncomplete = () => resolve(result as T);
      transaction.onerror = () => reject(transaction.error ?? new Error("Offline storage transaction failed."));
      transaction.onabort = () => reject(transaction.error ?? new Error("Offline storage transaction was cancelled."));
    });
  } finally {
    db.close();
  }
}
export async function cacheAttendanceRegister(userId: string, schoolId: string, classId: string, date: string, rows: OfflineAttendanceRow[]) {
  const key = registerKey(userId, schoolId, classId, date);
  await withStore<IDBValidKey>(STORE_REGISTERS, "readwrite", store => store.put({ key, rows, savedAt: Date.now() }));
}
export async function readCachedAttendanceRegister(userId: string, schoolId: string, classId: string, date: string): Promise<OfflineAttendanceRow[] | null> {
  const key = registerKey(userId, schoolId, classId, date);
  const cached = await withStore<{ key: string; rows: OfflineAttendanceRow[]; savedAt: number } | undefined>(STORE_REGISTERS, "readonly", store => store.get(key));
  if (!cached) return null;
  if (Date.now() - cached.savedAt > CACHE_TTL) {
    await withStore<undefined>(STORE_REGISTERS, "readwrite", store => store.delete(key));
    return null;
  }
  return cached.rows;
}
export async function queueAttendanceSync(item: Omit<PendingAttendanceSync, "key" | "queuedAt">) {
  const key = registerKey(item.userId, item.schoolId, item.classId, item.attendanceDate);
  const pending: PendingAttendanceSync = { ...item, key, queuedAt: Date.now() };
  await withStore<IDBValidKey>(STORE_QUEUE, "readwrite", store => store.put(pending));
}
export async function getPendingAttendanceSyncs(userId: string, schoolId: string): Promise<PendingAttendanceSync[]> {
  const all = await withStore<PendingAttendanceSync[]>(STORE_QUEUE, "readonly", store => store.getAll());
  return all.filter(item => item.userId === userId && item.schoolId === schoolId).sort((a, b) => a.queuedAt - b.queuedAt);
}
export async function removePendingAttendanceSync(key: string) {
  await withStore<undefined>(STORE_QUEUE, "readwrite", store => store.delete(key));
}
export async function clearAttendanceOfflineData(userId: string, schoolId: string) {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction([STORE_REGISTERS, STORE_QUEUE], "readwrite");
      for (const name of [STORE_REGISTERS, STORE_QUEUE]) {
        const request = transaction.objectStore(name).openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          if (String(cursor.key).startsWith(userId + ":" + schoolId + ":")) cursor.delete();
          cursor.continue();
        };
      }
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("Could not clear offline attendance data."));
      transaction.onabort = () => reject(transaction.error ?? new Error("Offline attendance cleanup was cancelled."));
    });
  } finally {
    db.close();
  }
}
