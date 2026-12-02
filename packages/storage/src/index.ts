export { loadStorageConfig, type StorageConfig } from './config.js';
export {
  createUploadStorage,
  type MultipartPart,
  type PartReceipt,
  type UploadStorage,
} from './multipart.js';

import { loadStorageConfig, type StorageConfig } from './config.js';
import { createUploadStorage, type UploadStorage } from './multipart.js';

export function createStorage(config: StorageConfig = loadStorageConfig()): UploadStorage {
  return createUploadStorage(config);
}
