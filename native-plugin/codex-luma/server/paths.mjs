import {join} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {mkdirSync,existsSync,statSync,renameSync,appendFileSync} from 'node:fs';

// Codex passes only the environment variables listed in .mcp.json, so every path has a fallback.
export const codexHome=process.env.CODEX_HOME||join(homedir(),'.codex');
export const localAppData=process.env.LOCALAPPDATA||join(homedir(),'AppData','Local');
// Shared with the Codex Luma tray edition (wallpaper themes, stats, status.json).
export const lumaRoot=join(localAppData,'LumaSkin');
// The tray edition's statistics folder. Its ledger is the only ledger: the plugin only reads it
// while the tray is running, and keeps it up to date itself when the tray is not.
export const statsDir=join(lumaRoot,'stats');
export const ledgerFile=join(statsDir,'analytics.sqlite');
export const statusFile=join(statsDir,'status.json');
// Plugin-only files (settings.json, server.log). LUMA_PLUGIN_DATA isolates tests from the real data.
export const dataDir=process.env.LUMA_PLUGIN_DATA||join(lumaRoot,'plugin');
export const pluginRoot=fileURLToPath(new URL('..',import.meta.url));
export const version='0.2.2';

export function ensureDataDir(){
  mkdirSync(dataDir,{recursive:true});
  return dataDir;
}

const logFile=()=>join(dataDir,'server.log');
// Events only: never prompts, messages, tokens or file contents.
export function log(event){
  try{
    ensureDataDir();
    const file=logFile();
    if(existsSync(file)&&statSync(file).size>=256*1024)renameSync(file,file+'.1');
    appendFileSync(file,new Date().toISOString()+' ['+process.pid+'] '+String(event).replace(/[\r\n]+/g,' ').slice(0,300)+'\n');
  }catch{/* Logging must never break the MCP stream. */}
}
