// 四个上游资产 service 的本地实现（vendor 的同名 service 重建）。
//
// 上游 services/{cappellaAvatarPack,cappellaEmojiPack,monetBackgroundImage,monetPortraitImage}.ts
// 全部落在 services/db 的 IndexedDB。嵌入面通过 vite 重定向把对这四个模块的引用换到这里，
// 读写都走 visualAssetCache 的独立库，避免污染宿主缓存；build / isSupported 语义逐字保持。
import type {
  StoredCappellaAvatarImage,
  StoredCappellaEmojiImage,
  StoredMonetBackgroundImage,
  StoredMonetPortraitImage,
} from '@/types';
import {
  clearStoredLocalVisualAsset,
  getStoredLocalVisualAsset,
  saveStoredLocalVisualAsset,
} from './visualAssetCache';

const CAPPELLA_CUSTOM_AVATAR_KEY = 'cappella_custom_avatar';
const CAPPELLA_CUSTOM_EMOJI_PACK_KEY = 'cappella_custom_emoji_pack';
const MONET_BACKGROUND_IMAGE_KEY = 'monet_background_image';
const MONET_PORTRAIT_IMAGE_KEY = 'monet_portrait_image';

const SUPPORTED_IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'];

const isSupportedImageFile = (file: File): boolean => {
  const lowerName = file.name.toLowerCase();
  return file.type.startsWith('image/') || SUPPORTED_IMAGE_EXTENSIONS.some(extension => lowerName.endsWith(extension));
};

/** 存档里的每一项都必须真的是个带 Blob 的图片，坏条目直接丢掉（和上游一致）。 */
const filterStoredImages = <T extends { blob: unknown; name: unknown }>(stored: T[]): T[] => (
  stored.filter(entry => entry?.blob instanceof Blob && typeof entry.name === 'string')
);

export const getCustomCappellaAvatar = async (): Promise<StoredCappellaAvatarImage[]> => {
  const stored = await getStoredLocalVisualAsset<StoredCappellaAvatarImage[]>(CAPPELLA_CUSTOM_AVATAR_KEY);
  return Array.isArray(stored) ? filterStoredImages(stored) : [];
};

export const saveCustomCappellaAvatar = async (images: StoredCappellaAvatarImage[]): Promise<void> => {
  await saveStoredLocalVisualAsset(CAPPELLA_CUSTOM_AVATAR_KEY, images);
};

export const clearCustomCappellaAvatar = async (): Promise<void> => {
  await clearStoredLocalVisualAsset(CAPPELLA_CUSTOM_AVATAR_KEY);
};

export const isSupportedCappellaAvatarFile = isSupportedImageFile;

export const buildStoredCappellaAvatar = (files: File[]): StoredCappellaAvatarImage[] => (
  files.map((file, index) => ({
    id: `${Date.now()}-${index}-${file.name}`,
    name: file.name,
    mimeType: file.type || 'application/octet-stream',
    blob: file,
  }))
);

export const getCustomCappellaEmojiPack = async (): Promise<StoredCappellaEmojiImage[]> => {
  const stored = await getStoredLocalVisualAsset<StoredCappellaEmojiImage[]>(CAPPELLA_CUSTOM_EMOJI_PACK_KEY);
  return Array.isArray(stored) ? filterStoredImages(stored) : [];
};

export const saveCustomCappellaEmojiPack = async (images: StoredCappellaEmojiImage[]): Promise<void> => {
  await saveStoredLocalVisualAsset(CAPPELLA_CUSTOM_EMOJI_PACK_KEY, images);
};

export const clearCustomCappellaEmojiPack = async (): Promise<void> => {
  await clearStoredLocalVisualAsset(CAPPELLA_CUSTOM_EMOJI_PACK_KEY);
};

export const isSupportedCappellaEmojiFile = isSupportedImageFile;

export const buildStoredCappellaEmojiPack = (files: File[]): StoredCappellaEmojiImage[] => (
  files.map((file, index) => ({
    id: `${Date.now()}-${index}-${file.name}`,
    name: file.name,
    mimeType: file.type || 'application/octet-stream',
    blob: file,
  }))
);

export const getMonetBackgroundImage = async (): Promise<StoredMonetBackgroundImage | null> => (
  getStoredLocalVisualAsset<StoredMonetBackgroundImage>(MONET_BACKGROUND_IMAGE_KEY)
);

export const saveMonetBackgroundImage = async (image: StoredMonetBackgroundImage): Promise<void> => {
  await saveStoredLocalVisualAsset(MONET_BACKGROUND_IMAGE_KEY, image);
};

export const clearMonetBackgroundImage = async (): Promise<void> => {
  await clearStoredLocalVisualAsset(MONET_BACKGROUND_IMAGE_KEY);
};

export const isSupportedMonetBackgroundFile = isSupportedImageFile;

export const buildStoredMonetBackgroundImage = (file: File): StoredMonetBackgroundImage => ({
  id: `${Date.now()}-${file.name}`,
  name: file.name,
  mimeType: file.type || 'application/octet-stream',
  blob: file,
});

export const getMonetPortraitImage = async (): Promise<StoredMonetPortraitImage | null> => (
  getStoredLocalVisualAsset<StoredMonetPortraitImage>(MONET_PORTRAIT_IMAGE_KEY)
);

export const saveMonetPortraitImage = async (image: StoredMonetPortraitImage): Promise<void> => {
  await saveStoredLocalVisualAsset(MONET_PORTRAIT_IMAGE_KEY, image);
};

export const clearMonetPortraitImage = async (): Promise<void> => {
  await clearStoredLocalVisualAsset(MONET_PORTRAIT_IMAGE_KEY);
};

export const isSupportedMonetPortraitFile = isSupportedImageFile;

export const buildStoredMonetPortraitImage = (file: File): StoredMonetPortraitImage => ({
  id: `${Date.now()}-${file.name}`,
  name: file.name,
  mimeType: file.type || 'application/octet-stream',
  blob: file,
});
