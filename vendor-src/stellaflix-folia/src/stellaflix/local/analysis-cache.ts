// 嵌入面的独立分析缓存：上游 services/db 的整曲分析（鼓点/人声包络）走 IndexedDB，
// iframe 内的本地播放器表面不需要跨会话留存，也不该和宿主的库共用一个 IDB。
// 因此这里给出同签名的内存实现：读恒未命中，写只留进程内，避免把分析数据落进宿主存储。
const memory = new Map<string, unknown>();

export const getFromCache = async <T>(key: string): Promise<T | undefined> => {
  if (!key) return undefined;
  return memory.get(key) as T | undefined;
};

export const saveToCache = async <T>(key: string, value: T): Promise<void> => {
  if (!key) return;
  memory.set(key, value);
};
