// src/stellaflix/local/localVisualizerAssetStore.ts
// 上游 stores/useVisualizerAssetStore 的本地复刻（vendor 的 localVisualizerAssetStore 重建）。
//
// 为什么包一层而不是直接用上游 store：
//   ① 嵌入面是 iframe，上游 store 的 isLoading* 初始为 true，只有完整应用里的
//      hooks/useAppPreferences 才会在挂载时读档并置 false；嵌入面不加载那个 hook，
//      面板会一直认为资产在读取中 → 上传按钮永久 disabled。
//   ② 上游 store 只持状态，不持久化；存档读回与 stored* → 对象 URL 派生散落在 React
//      effect 里。这里把「读档 + 派生」收进 store 自身，并接 visualAssetCache 的独立
//      IndexedDB，写入/读取同一处，重启后用户上传的图仍在。
// 字段与 setter 名逐字复刻上游，面板（MonetSettingsPanel / CappellaSettingsPanel）按名取用。

import { create } from 'zustand';
import type {
    CappellaAvatarImage,
    CappellaEmojiImage,
    MonetBackgroundImage,
    MonetPortraitImage,
    StoredCappellaAvatarImage,
    StoredCappellaEmojiImage,
    StoredMonetBackgroundImage,
    StoredMonetPortraitImage,
} from '@/types';
import { createSafeObjectUrl } from '@/utils/blobGuards';
import { getStoredLocalVisualAsset } from './visualAssetCache';

export type VisualizerAssetState = {
    storedCappellaEmojiPack: StoredCappellaEmojiImage[];
    cappellaCustomEmojiImages: CappellaEmojiImage[];
    isLoadingCappellaCustomEmojiPack: boolean;
    storedCappellaAvatarPack: StoredCappellaAvatarImage[];
    cappellaCustomAvatarImages: CappellaAvatarImage[];
    isLoadingCappellaCustomAvatarPack: boolean;
    storedMonetBackgroundImage: StoredMonetBackgroundImage | null;
    monetBackgroundImage: MonetBackgroundImage | null;
    isLoadingMonetBackgroundImage: boolean;
    storedMonetPortraitImage: StoredMonetPortraitImage | null;
    monetPortraitImage: MonetPortraitImage | null;
    isLoadingMonetPortraitImage: boolean;
    setStoredCappellaEmojiPack: (pack: StoredCappellaEmojiImage[]) => void;
    setCappellaCustomEmojiImages: (images: CappellaEmojiImage[]) => void;
    setIsLoadingCappellaCustomEmojiPack: (loading: boolean) => void;
    setStoredCappellaAvatarPack: (pack: StoredCappellaAvatarImage[]) => void;
    setCappellaCustomAvatarImages: (images: CappellaAvatarImage[]) => void;
    setIsLoadingCappellaCustomAvatarPack: (loading: boolean) => void;
    setStoredMonetBackgroundImage: (image: StoredMonetBackgroundImage | null) => void;
    setMonetBackgroundImage: (image: MonetBackgroundImage | null) => void;
    setIsLoadingMonetBackgroundImage: (loading: boolean) => void;
    setStoredMonetPortraitImage: (image: StoredMonetPortraitImage | null) => void;
    setMonetPortraitImage: (image: MonetPortraitImage | null) => void;
    setIsLoadingMonetPortraitImage: (loading: boolean) => void;
};

/** 四组资产的键位：visualAssetCache 的键、store 的 stored/images/loading 字段、是否多图。 */
const ASSET_GROUPS = [
    {
        key: 'cappella_custom_emoji_pack',
        storedKey: 'storedCappellaEmojiPack',
        imagesKey: 'cappellaCustomEmojiImages',
        loadingKey: 'isLoadingCappellaCustomEmojiPack',
        multiple: true,
    },
    {
        key: 'cappella_custom_avatar',
        storedKey: 'storedCappellaAvatarPack',
        imagesKey: 'cappellaCustomAvatarImages',
        loadingKey: 'isLoadingCappellaCustomAvatarPack',
        multiple: true,
    },
    {
        key: 'monet_background_image',
        storedKey: 'storedMonetBackgroundImage',
        imagesKey: 'monetBackgroundImage',
        loadingKey: 'isLoadingMonetBackgroundImage',
        multiple: false,
    },
    {
        key: 'monet_portrait_image',
        storedKey: 'storedMonetPortraitImage',
        imagesKey: 'monetPortraitImage',
        loadingKey: 'isLoadingMonetPortraitImage',
        multiple: false,
    },
] as const;

type AssetGroup = (typeof ASSET_GROUPS)[number];

/** 存档里的一项要真的是带 Blob 的图片；否则丢掉（和上游 service 的过滤一致）。 */
const isStoredImage = (value: unknown): value is StoredCappellaEmojiImage => (
    Boolean(value) && typeof value === 'object'
    && (value as { blob?: unknown }).blob instanceof Blob
    && typeof (value as { name?: unknown }).name === 'string'
);

/** 单图存档或一组存档都归一成「多图数组 / 单图或 null」。 */
const normalizeStored = (value: unknown, multiple: boolean): unknown => {
    const list = (Array.isArray(value) ? value : value ? [value] : []).filter(isStoredImage);
    return multiple ? list : list[0] ?? null;
};

/** stored* → 带对象 URL 的 *Images：坏 Blob 跳过，旧 URL 由订阅统一回收。 */
const toImages = (value: unknown): Array<{ id: string; name: string; url: string }> => (
    (Array.isArray(value) ? value : value ? [value] : [])
        .map(image => ({ image, url: createSafeObjectUrl(image.blob) }))
        .filter(({ url }) => Boolean(url))
        .map(({ image, url }) => ({ id: image.id, name: image.name, url: url as string }))
);

export const useLocalVisualizerAssetStore = create<VisualizerAssetState>((set) => ({
    storedCappellaEmojiPack: [],
    cappellaCustomEmojiImages: [],
    isLoadingCappellaCustomEmojiPack: true,
    storedCappellaAvatarPack: [],
    cappellaCustomAvatarImages: [],
    isLoadingCappellaCustomAvatarPack: true,
    storedMonetBackgroundImage: null,
    monetBackgroundImage: null,
    isLoadingMonetBackgroundImage: true,
    storedMonetPortraitImage: null,
    monetPortraitImage: null,
    isLoadingMonetPortraitImage: true,
    setStoredCappellaEmojiPack: (pack) => set({ storedCappellaEmojiPack: pack }),
    setCappellaCustomEmojiImages: (images) => set({ cappellaCustomEmojiImages: images }),
    setIsLoadingCappellaCustomEmojiPack: (loading) => set({ isLoadingCappellaCustomEmojiPack: loading }),
    setStoredCappellaAvatarPack: (pack) => set({ storedCappellaAvatarPack: pack }),
    setCappellaCustomAvatarImages: (images) => set({ cappellaCustomAvatarImages: images }),
    setIsLoadingCappellaCustomAvatarPack: (loading) => set({ isLoadingCappellaCustomAvatarPack: loading }),
    setStoredMonetBackgroundImage: (image) => set({ storedMonetBackgroundImage: image }),
    setMonetBackgroundImage: (image) => set({ monetBackgroundImage: image }),
    setIsLoadingMonetBackgroundImage: (loading) => set({ isLoadingMonetBackgroundImage: loading }),
    setStoredMonetPortraitImage: (image) => set({ storedMonetPortraitImage: image }),
    setMonetPortraitImage: (image) => set({ monetPortraitImage: image }),
    setIsLoadingMonetPortraitImage: (loading) => set({ isLoadingMonetPortraitImage: loading }),
}));

/** 兼容上游命名：外部（含 vite alias 后的上游文件）按 `useVisualizerAssetStore` 取用。 */
export const useVisualizerAssetStore = useLocalVisualizerAssetStore;

/**
 * 订阅 stored* 派生 *Images：stored* 每次变化就用新存档重建对象 URL，
 * 并回收上一批 URL（否则每次上传/清空都会漏一条 blob URL）。
 */
useLocalVisualizerAssetStore.subscribe((state, prev) => {
    for (const group of ASSET_GROUPS) {
        const stored = state[group.storedKey];
        if (stored === prev[group.storedKey]) continue;

        const images = toImages(stored);
        const before = prev[group.imagesKey];
        useLocalVisualizerAssetStore.setState(
            group.multiple
                ? { [group.imagesKey]: images }
                : { [group.imagesKey]: images[0] ?? null },
        );
        const oldOnes = Array.isArray(before) ? before : before ? [before] : [];
        for (const image of oldOnes) {
            URL.revokeObjectURL(image.url);
        }
    }
});

let restoreStarted = false;

/**
 * 从 visualAssetCache 读回四组资产：写入 stored*、派生 *Images（经上面的订阅）、
 * 并把四个 isLoading* 收口为 false。重复调用只跑一次（和 vendor 的 $i 一致）。
 * 读档失败的那一组按「没有」处理，也照样收口——不能因为一次坏读让按钮永久禁用。
 */
export const restoreLocalVisualizerAssets = async (): Promise<void> => {
    if (restoreStarted) return;
    restoreStarted = true;

    const read = async (key: string, multiple: boolean): Promise<unknown> => {
        try {
            return normalizeStored(await getStoredLocalVisualAsset(key), multiple);
        } catch {
            return multiple ? [] : null;
        }
    };

    const [
        storedCappellaEmojiPack,
        storedCappellaAvatarPack,
        storedMonetBackgroundImage,
        storedMonetPortraitImage,
    ] = await Promise.all([
        read('cappella_custom_emoji_pack', true),
        read('cappella_custom_avatar', true),
        read('monet_background_image', false),
        read('monet_portrait_image', false),
    ]);

    useLocalVisualizerAssetStore.setState({
        storedCappellaEmojiPack,
        storedCappellaAvatarPack,
        storedMonetBackgroundImage,
        storedMonetPortraitImage,
    } as Partial<VisualizerAssetState>);

    // 关键回归点：四个 loading 必须收口为 false，否则上传/清空按钮永久禁用。
    const {
        setIsLoadingCappellaCustomEmojiPack,
        setIsLoadingCappellaCustomAvatarPack,
        setIsLoadingMonetBackgroundImage,
        setIsLoadingMonetPortraitImage,
    } = useLocalVisualizerAssetStore.getState();
    setIsLoadingCappellaCustomEmojiPack(false);
    setIsLoadingCappellaCustomAvatarPack(false);
    setIsLoadingMonetBackgroundImage(false);
    setIsLoadingMonetPortraitImage(false);
};

/** The asset half of the former settings snapshot, for the settings surfaces that edit them. */
export const selectVisualizerAssetSnapshot = (state: VisualizerAssetState) => ({
    cappellaCustomAvatarImages: state.cappellaCustomAvatarImages,
    cappellaCustomEmojiImages: state.cappellaCustomEmojiImages,
    isLoadingCappellaCustomAvatarPack: state.isLoadingCappellaCustomAvatarPack,
    isLoadingCappellaCustomEmojiPack: state.isLoadingCappellaCustomEmojiPack,
    isLoadingMonetBackgroundImage: state.isLoadingMonetBackgroundImage,
    isLoadingMonetPortraitImage: state.isLoadingMonetPortraitImage,
    monetBackgroundImage: state.monetBackgroundImage,
    monetPortraitImage: state.monetPortraitImage,
    setCappellaCustomAvatarImages: state.setCappellaCustomAvatarImages,
    setCappellaCustomEmojiImages: state.setCappellaCustomEmojiImages,
    setIsLoadingCappellaCustomAvatarPack: state.setIsLoadingCappellaCustomAvatarPack,
    setIsLoadingCappellaCustomEmojiPack: state.setIsLoadingCappellaCustomEmojiPack,
    setIsLoadingMonetBackgroundImage: state.setIsLoadingMonetBackgroundImage,
    setIsLoadingMonetPortraitImage: state.setIsLoadingMonetPortraitImage,
    setMonetBackgroundImage: state.setMonetBackgroundImage,
    setMonetPortraitImage: state.setMonetPortraitImage,
    setStoredCappellaAvatarPack: state.setStoredCappellaAvatarPack,
    setStoredCappellaEmojiPack: state.setStoredCappellaEmojiPack,
    setStoredMonetBackgroundImage: state.setStoredMonetBackgroundImage,
    setStoredMonetPortraitImage: state.setStoredMonetPortraitImage,
    storedCappellaAvatarPack: state.storedCappellaAvatarPack,
    storedCappellaEmojiPack: state.storedCappellaEmojiPack,
    storedMonetBackgroundImage: state.storedMonetBackgroundImage,
    storedMonetPortraitImage: state.storedMonetPortraitImage,
});
