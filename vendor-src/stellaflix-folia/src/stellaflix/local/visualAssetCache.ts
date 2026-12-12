// 嵌入面的本地视觉资产持久层（vendor 的 visualAssetCache 重建）。
//
// 上游把用户上传的可视化图片（Cappella 表情/头像、Monet 背景/肖像、歌词字体）存在
// services/db 的 IndexedDB 里，和宿主曲库分析共用一个库。嵌入面是 iframe 内的独立表面，
// 不该把二进制资产写进宿主的库，因此这里另开一个专用库：
//   DB   = stellaflix-folia-visual-assets-v1
//   store = assets（keyPath 缺省，按 key 读写）
// 只认识白名单里的资产键（外加 tempera_layer_image_ 前缀），其余键直接抛错，
// 避免把任意 key 落进这个库。

/**
 * 本地视觉资产库名（全仓唯一真源）。入口产物守卫锚点等需要字面面的调用方一律引用本常量，
 * 不要再各写一份键名字面量；改动这里即可全局生效。
 */
export const LOCAL_VISUAL_ASSET_DB_NAME = 'stellaflix-folia-visual-assets-v1';
const STORE_NAME = 'assets';

const SUPPORTED_KEYS = new Set([
  'cappella_custom_avatar',
  'cappella_custom_emoji_pack',
  'monet_background_image',
  'monet_portrait_image',
  'lyrics_uploaded_font',
]);

/** 只放行已知的资产键与 Tempera 图层前缀；其余一律拒绝（和 vendor 行为一致）。 */
const assertSupportedKey = (key: string): void => {
  if (!SUPPORTED_KEYS.has(key) && !key.startsWith('tempera_layer_image_')) {
    throw new Error('Unsupported local visual asset');
  }
};

type TransactionMode = 'readonly' | 'readwrite';

/**
 * 打开一次事务并执行 `run`。事务结束（complete/abort/error）时关闭连接，
 * 保证 iframe 卸载、页面隐藏时不会留下阻塞的 IDB 连接。
 */
const runTransaction = <T>(mode: TransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => (
  new Promise<T>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Local visual asset storage is unavailable'));
      return;
    }

    let settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    const request = indexedDB.open(LOCAL_VISUAL_ASSET_DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onerror = () => fail(request.error ?? new Error('Unable to open local visual asset storage'));
    request.onblocked = () => fail(new Error('Local visual asset storage is busy'));
    request.onsuccess = () => {
      const db = request.result;
      if (settled) {
        db.close();
        return;
      }
      // 别的标签页升级版本时，先关掉旧连接，别让它卡在 blocked。
      db.onversionchange = () => db.close();
      try {
        const transaction = db.transaction(STORE_NAME, mode);
        const store = transaction.objectStore(STORE_NAME);
        const inner = run(store);
        transaction.oncomplete = () => {
          db.close();
          if (!settled) {
            settled = true;
            resolve(inner.result);
          }
        };
        transaction.onabort = () => {
          db.close();
          fail(transaction.error ?? inner.error ?? new Error('Local visual asset transaction aborted'));
        };
        transaction.onerror = () => {
          db.close();
          fail(transaction.error ?? inner.error ?? new Error('Local visual asset transaction failed'));
        };
      } catch (error) {
        db.close();
        fail(error);
      }
    };
  })
);

/** 读回一个已保存的资产；没有 / 读坏都当没有（返回 null，不抛）。 */
export const getStoredLocalVisualAsset = async <T>(key: string): Promise<T | null> => {
  assertSupportedKey(key);
  const stored = await runTransaction<T | undefined>('readonly', store => store.get(key));
  return stored ?? null;
};

/** 写一个资产（整块覆盖）。 */
export const saveStoredLocalVisualAsset = async <T>(key: string, value: T): Promise<void> => {
  assertSupportedKey(key);
  await runTransaction('readwrite', store => store.put(value, key));
};

/** 清掉一个资产。 */
export const clearStoredLocalVisualAsset = async (key: string): Promise<void> => {
  assertSupportedKey(key);
  await runTransaction('readwrite', store => store.delete(key));
};
