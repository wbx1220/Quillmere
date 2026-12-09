import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { installedProgram, toolDirs } from './tex-tools.mjs';
import { locateDependencies, resolveDependencies } from './tex-dependencies.mjs';

const runFile = promisify(execFile);
const windows = process.platform === 'win32';

// Everything here comes from the selected compiler and the local ownership
// index. Neither project folders nor user-supplied programs enter the command.
export async function prepareInstallation({engine, distribution, files}) {
  const resolved = resolveDependencies(files, distribution);
  if (!resolved.packages.length) return {};
  const known = files.filter(file => !resolved.unknown.includes(file));
  const executable = await installedProgram(engine);
  const bin = path.dirname(executable);
  const managerName = distribution === 'texlive' ? (windows ? 'tlmgr.bat' : 'tlmgr') : (windows ? 'miktex.exe' : 'miktex');
  const manager = path.join(bin, managerName);
  try {
    await access(manager, constants.X_OK);
    await access(path.join(bin, windows ? 'kpsewhich.exe' : 'kpsewhich'), constants.X_OK);
  } catch {
    return {unavailable:'编译器目录中找不到可用的 ' + managerName + ' 或 kpsewhich，请用此发行版的包管理器手动安装。'};
  }
  return {plan:{engine, distribution, executable, bin, manager, known}};
}

async function missingFiles(plan, environment) {
  const found = await locateDependencies(plan.known, {
    ...plan, workDir:plan.bin, environment, deadline:Date.now() + 5000,
  });
  if (!found) throw new Error('kpsewhich 无法读取本机 LaTeX 文件索引，请检查该发行版的安装。');
  return plan.known.filter(file => !found.has(file.toLowerCase()));
}

function installationError(error, distribution) {
  const manager = distribution === 'miktex' ? 'MiKTeX' : 'TeX Live';
  const output = [error.stderr, error.stdout, error.code].join('\n');
  if (error.killed) return '安装等待超时，请检查包管理器是否仍在运行。';
  if (/permission denied|not writable|access is denied|not have permission|EACCES|EPERM|拒绝访问/i.test(output)) {
    return manager + ' 没有写入权限，请通过发行版的包管理器安装这些宏包。';
  }
  if (/cross release|older than remote|newer than remote|repository.*version|update --self/i.test(output)) {
    return '本机 ' + manager + ' 与软件源版本不匹配，请检查发行年份或更新包管理器。';
  }
  return manager + ' 未完成安装，请检查网络、镜像源及宏包管理器状态。';
}

export async function installDependencies(plan) {
  const environment = {...process.env};
  const pathKey = Object.keys(environment).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
  environment[pathKey] = [plan.bin, ...toolDirs].join(path.delimiter);
  if (windows) environment.NoDefaultCurrentDirectoryInExePath = '1';
  // Another project or the desktop package manager may have repaired some
  // files since compilation. Only install the remaining approved packages.
  const missing = await missingFiles(plan, environment);
  if (!missing.length) return;
  const {packages} = resolveDependencies(missing, plan.distribution);
  const batch = windows && plan.distribution === 'texlive';
  const program = batch ? path.join(process.env.SystemRoot, 'System32', 'cmd.exe') : plan.manager;
  const args = plan.distribution === 'texlive' ? ['install', '--reinstall'] : ['packages', 'install'];
  // cmd runs in the selected bin directory, so no path or manuscript text
  // needs shell interpolation. Arguments are restricted manifest identifiers.
  if (batch) args.unshift('/d', '/v:off', '/c', 'tlmgr.bat');
  try {
    const running = runFile(program, [...args, ...packages], {
      cwd:plan.bin, env:environment, windowsHide:true, timeout:300_000, maxBuffer:4 * 1024 * 1024,
    });
    running.child.stdin?.end();
    await running;
  } catch (error) {
    throw new Error(installationError(error, plan.distribution));
  }
  const remaining = await missingFiles(plan, environment);
  if (remaining.length) throw new Error('安装后仍找不到 ' + remaining.join('、') + '，请检查本机宏包及文件索引。');
}
