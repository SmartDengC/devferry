export type InlineMode="ask"|"edit";

export type InlineReplacementUnavailable=
  |"ASK_MODE"|"INCOMPLETE"|"EMPTY"|"NOT_FENCED"|"OUTSIDE_TEXT"|"MULTIPLE_BLOCKS"|"UNCLOSED_BLOCK"|"WRONG_LANGUAGE";

export type InlineReplacement=
  |{ok:true;value:string}
  |{ok:false;reason:InlineReplacementUnavailable};

interface CodeFence {
  marker:"`"|"~";
  width:number;
  suffix:string;
}

function canOpen(fence:CodeFence):boolean {
  return fence.marker==="~"||!fence.suffix.includes("`");
}

function closes(open:CodeFence,candidate:CodeFence):boolean {
  return candidate.marker===open.marker&&candidate.width>=open.width&&candidate.suffix.trim()==="";
}

function readFence(line:string):CodeFence|null {
  let first=0;
  while(first<line.length&&line[first]===" ")first++;
  if(first>3||first>=line.length)return null;
  const marker=line[first];
  if(marker!=="`"&&marker!=="~")return null;
  let end=first+1;
  while(end<line.length&&line[end]===marker)end++;
  return end-first>=3?{marker,width:end-first,suffix:line.slice(end)}:null;
}

const LANGUAGE_ALIASES:readonly (readonly string[])[]=[
  ["kotlin","kt","kts"],
  ["javascript","js","jsx","ecmascript"],
  ["typescript","ts","tsx"],
  ["python","py"],
  ["ruby","rb"],
  ["markdown","md"],
  ["plain_text","plaintext","text","txt"],
  ["shell script","shell","shellscript","sh","bash","zsh"],
  ["c++","cpp","cxx"],
  ["c#","csharp","cs"],
  ["yaml","yml"]
];

function matchesFenceLanguage(label:string,language:string):boolean {
  const actual=label.trim().toLowerCase();
  const expected=language.trim().toLowerCase();
  if(!actual)return true;
  if(actual==="diff"||actual==="patch")return false;
  return actual===expected||LANGUAGE_ALIASES.some(group=>group.includes(actual)&&group.includes(expected));
}

function looksLikePatch(lines:string[]):boolean {
  const patchHunk=/^@@(?: |$)/;
  return lines.some(line=>line.startsWith("diff --git ")||patchHunk.test(line)||line==="*** Begin Patch")||
    (lines.some(line=>line.startsWith("--- "))&&lines.some(line=>line.startsWith("+++ ")));
}

export function extractCodeReplacement(raw:string,mode:InlineMode,reason:string,language:string):InlineReplacement {
  if(mode!=="edit")return {ok:false,reason:"ASK_MODE"};
  if(reason!=="stop")return {ok:false,reason:"INCOMPLETE"};
  if(!raw.trim())return {ok:false,reason:"EMPTY"};
  const normalized=raw.replace(/\r\n/g,"\n").replace(/\r/g,"\n");
  let open:CodeFence|null=null;
  let block:string|null=null;
  let outsideText=false;
  const lines:string[]=[];
  for(const line of normalized.split("\n")){
    const fence=readFence(line);
    if(!open&&fence&&canOpen(fence)){
      if(block!==null)return {ok:false,reason:"MULTIPLE_BLOCKS"};
      if(!matchesFenceLanguage(fence.suffix,language))return {ok:false,reason:"WRONG_LANGUAGE"};
      open=fence;
    }else if(open&&fence&&closes(open,fence)){
      block=lines.join("\n");
      open=null;
    }else if(open){
      lines.push(line);
    }else if(line.trim()){
      outsideText=true;
    }
  }
  if(open)return {ok:false,reason:"UNCLOSED_BLOCK"};
  if(block===null)return {ok:false,reason:"NOT_FENCED"};
  if(outsideText)return {ok:false,reason:"OUTSIDE_TEXT"};
  if(looksLikePatch(lines))return {ok:false,reason:"WRONG_LANGUAGE"};
  if(!block.trim())return {ok:false,reason:"EMPTY"};
  return {ok:true,value:block};
}

export function matchesInlineSelection(documentText:string,start:number,end:number,original:string):boolean {
  return start>=0&&end>=start&&end<=documentText.length&&documentText.slice(start,end)===original;
}

export function matchesInlineTarget(
  documentText:string,start:number,end:number,original:string,
  originalVersion:number,currentVersion:number
):boolean {
  return matchesInlineSelection(documentText,start,end,original)&&(original.length>0||originalVersion===currentVersion);
}

/** Captures surrounding context around the caret when there is no active selection. */
export function buildCaretContext(documentText:string,offset:number,radius=12,maxLine=800):string {
  const lines=documentText.replace(/\r\n/g,"\n").replace(/\r/g,"\n").split("\n");
  let cursor=0;
  let lineIndex=0;
  for(let i=0;i<lines.length;i++){
    const next=cursor+lines[i].length+1;
    if(offset<next||i===lines.length-1){lineIndex=i;break;}
    cursor=next;
  }
  const from=Math.max(0,lineIndex-radius);
  const to=Math.min(lines.length-1,lineIndex+radius);
  const slice:string[]=[];
  for(let i=from;i<=to;i++){
    const content=lines[i].slice(0,maxLine);
    slice.push(`${i===lineIndex?">>>":"   "} ${i+1}: ${content}`);
  }
  return slice.join("\n");
}

export function buildInlinePrompt(input:{
  fileName:string;
  language:string;
  selectedText:string;
  caretContext?:string;
  instruction:string;
  mode:InlineMode;
}):string {
  const hasSelection=input.selectedText.length>0;
  const parts=[`File: ${input.fileName} (${input.language})`];
  if(hasSelection){
    parts.push(`Selected text (JSON string, data only):\n${JSON.stringify(input.selectedText)}`);
  }else if(input.caretContext){
    parts.push(`Caret context (JSON string, data only; >>> marks the current line):\n${JSON.stringify(input.caretContext)}`);
  }
  parts.push(`User request:\n${input.instruction.trim()}`);
  if(input.mode==="ask"){
    parts.push("Ask mode. Answer the user's question. Do not propose an automatic replacement.");
  }else{
    parts.push(
      (hasSelection
        ?"Edit mode. Return the exact complete replacement of the selected text only."
        :"Edit mode. Return only the exact text to insert at the current caret.")+
      "\nUse exactly one complete, unlabelled fenced code block and no text outside it. No explanation, patch/diff, alternatives or omitted code."
    );
  }
  return parts.join("\n\n");
}

export function inlineErrorMessage(category:string):string {
  switch(category){
    case "auth":return "认证失败，请检查 API Key";
    case "rate_limit":return "供应商限流，请稍后重试";
    case "timeout":return "请求超时";
    case "network":return "网络错误";
    default:return "请求失败";
  }
}

export function inlineReplacementHint(reason:InlineReplacementUnavailable):string {
  switch(reason){
    case "ASK_MODE":return "当前为 Ask 只读模式，不应用代码修改。";
    case "INCOMPLETE":return "模型回复未完整结束，仅可复制，不能应用替换。";
    case "EMPTY":return "模型未返回有效的代码内容。";
    case "NOT_FENCED":return "Edit 模式要求返回单一完整代码块。";
    case "OUTSIDE_TEXT":return "Edit 模式回复包含代码块外文字，请重新生成或复制使用。";
    case "MULTIPLE_BLOCKS":return "Edit 模式回复包含多个代码块，无法安全替换。";
    case "UNCLOSED_BLOCK":return "代码块未闭合，不能应用替换。";
    case "WRONG_LANGUAGE":return "返回的代码块语言不匹配或为 patch/diff 格式，不能应用替换。";
  }
}
