export interface FileLike { name: string; type?: string; webkitRelativePath?: string; relativePath?: string }
export function isImage(file: FileLike): boolean;
export function selectImages<T extends FileLike>(files: Iterable<T>): T[];
export function folderName(files: Iterable<FileLike>): string;
