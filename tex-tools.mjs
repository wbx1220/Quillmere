import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import path from 'node:path';

// A ZIP may contain arbitrary filenames. Resolve tools from installed PATH directories
// before launching anything with the manuscript as its working directory.
export const toolDirs = (process.env.PATH ?? '').split(path.delimiter)
  .map(dir => dir.trim().replace(/^"(.*)"$/, '$1')).filter(dir => path.isAbsolute(dir));

export async function installedProgram(name) {
  const filename = process.platform === 'win32' ? name + '.exe' : name;
  for (const dir of toolDirs) {
    const candidate = path.join(dir, filename);
    try {
      if (!(await stat(candidate)).isFile()) continue;
      await access(candidate, constants.X_OK);
      return candidate;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    }
  }
  throw new Error(`未找到 ${name}，请安装 TeX 发行版并将程序加入 PATH。`);
}
