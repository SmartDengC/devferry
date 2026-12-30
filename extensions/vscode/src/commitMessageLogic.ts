export const MAX_DIFF_FILES=20;
export const MAX_DIFF_CHARS=12_000;
const MAX_FILE_LINES=80;
const MESSAGE_FENCE=/^```[A-Za-z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/;

export interface CommitDiffFile {
  status:string;
  path:string;
  diff:string;
}

export function cleanCommitMessage(raw:string):string {
  const trimmed=raw.trim();
  const matched=MESSAGE_FENCE.exec(trimmed);
  return matched?matched[1].trim():trimmed;
}

export function trimUnifiedDiff(raw:string,maxLines=MAX_FILE_LINES):string {
  if(!raw.trim())return "";
  const lines=raw.replaceAll("\r\n","\n").replaceAll("\r","\n").split("\n");
  if(lines.length<=maxLines)return lines.join("\n");
  return `${lines.slice(0,maxLines).join("\n")}\n... (${lines.length-maxLines} more lines)`;
}

export function formatCommitDiff(files:CommitDiffFile[]):string {
  if(!files.length)return "";
  let text=`Changed files (${files.length}):\n`;
  const detailLimit=MAX_DIFF_CHARS-80;
  let included=0;
  for(const file of files.slice(0,MAX_DIFF_FILES)){
    if(text.length>=detailLimit)break;
    included++;
    const entry=`\n### ${file.status}: ${file.path}\n${trimUnifiedDiff(file.diff)}`;
    const remaining=detailLimit-text.length;
    text+=entry.slice(0,Math.min(entry.length,remaining));
    if(entry.length>remaining){
      text+="\n... (truncated)\n";
      break;
    }
    text+="\n";
  }
  if(included<files.length){
    text+=`\n... and ${files.length-included} more file(s)\n`;
  }
  return text;
}

export function buildCommitPrompt(diff:string):string {
  return [
    "根据所选 Git 变更生成中文 Conventional Commits 消息。",
    "第一行使用 <type>(<scope>): <简短中文摘要>，建议 25 字以内。",
    "type 可用 feat、fix、refactor、docs、test、style、perf、chore、build、ci。",
    "scope 使用变更模块或目录，跨多个不相关模块时可以省略。",
    "标题后空一行，用 1–5 条以 \"- \" 开头的条目说明具体改动。",
    "只输出消息正文，不使用代码围栏，只根据下方变更内容生成。",
    "",
    diff
  ].join("\n");
}

export function commitErrorMessage(category:string):string {
  switch(category){
    case "auth":return "认证失败，请检查 API Key。";
    case "rate_limit":return "供应商限流，请稍后重试。";
    case "timeout":return "模型请求超时。";
    case "network":return "网络连接失败。";
    default:return "生成 Commit 信息失败。";
  }
}
