export type CommentTargetKind="auto"|"class"|"method"|"line";

export type CommentDocStyle=
  |"c-doc"|"triple-slash"|"triple-slash-xml"|"python-docstring"
  |"hash-line"|"dash-line"|"html-comment"|"block-only";

export type CommentAnnotationStyle="none"|"at"|"hash-bracket"|"bracket";
export type CommentPlacement="before-line"|"after-line";

export interface CommentStyle {
  languageLabel:string;
  docStyle:CommentDocStyle;
  linePrefix:string|null;
  annotationStyle:CommentAnnotationStyle;
}

export interface CommentPlan {
  fileName:string;
  style:CommentStyle;
  effectiveDocStyle:CommentDocStyle;
  detectedKind:Exclude<CommentTargetKind,"auto">;
  effectiveKind:Exclude<CommentTargetKind,"auto">;
  targetStartLine:number;
  targetEndLine:number;
  insertLine:number;
  insertOffset:number;
  placement:CommentPlacement;
  needsLeadingNewline:boolean;
  anchorStartOffset:number;
  anchorEndOffset:number;
  indent:string;
  targetText:string;
  anchorPreviewText:string;
  nearbyContext:string;
  annotationsIncluded:boolean;
}

export type CommentUnavailable=
  |"INCOMPLETE"|"EMPTY"|"NOT_FENCED"|"OUTSIDE_TEXT"|"MULTIPLE_BLOCKS"|"UNCLOSED_BLOCK"|"NOT_COMMENT";

export type CommentResult=
  |{ok:true;displayText:string;insertText:string}
  |{ok:false;reason:CommentUnavailable};

interface DocLine {start:number;end:number;text:string;}

const COMMENT_CONTEXT_RADIUS=15;
const COMMENT_MAX_CONTEXT_LINE=800;
const MAX_PYTHON_SIGNATURE_LOOKAHEAD=30;

export function commentKindDisplayName(kind:CommentTargetKind):string {
  switch(kind){
    case "auto":return "自动";
    case "class":return "类注释";
    case "method":return "方法注释";
    case "line":return "行注释";
  }
}

export function formatCommentBadge(plan:CommentPlan):string {
  const range=plan.targetStartLine===plan.targetEndLine
    ?`第 ${plan.targetStartLine+1} 行`
    :`第 ${plan.targetStartLine+1}–${plan.targetEndLine+1} 行`;
  return `${commentKindDisplayName(plan.effectiveKind)} · ${range}${plan.annotationsIncluded?"（含注解上方）":""}`;
}

export function resolveCommentStyle(fileName:string,languageId:string):CommentStyle {
  const dot=fileName.lastIndexOf(".");
  const ext=dot>=0?fileName.slice(dot+1).toLowerCase():"";
  const ft=languageId.toLowerCase();
  const key=ext||ft;
  const has=(...items:string[])=>items.includes(key)||items.includes(ft);
  if(has("kt","kts","kotlin"))return {languageLabel:"Kotlin",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"at"};
  if(has("java"))return {languageLabel:"Java",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"at"};
  if(has("ts","tsx","mts","cts","typescript","typescriptreact"))return {languageLabel:"TypeScript",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"at"};
  if(has("js","jsx","mjs","cjs","javascript","javascriptreact","ecmascript"))return {languageLabel:"JavaScript",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"at"};
  if(has("go","golang"))return {languageLabel:"Go",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"none"};
  if(has("rs","rust"))return {languageLabel:"Rust",docStyle:"triple-slash",linePrefix:"// ",annotationStyle:"hash-bracket"};
  if(has("cs","csharp","c#"))return {languageLabel:"C#",docStyle:"triple-slash-xml",linePrefix:"// ",annotationStyle:"bracket"};
  if(has("py","pyi","python"))return {languageLabel:"Python",docStyle:"python-docstring",linePrefix:"# ",annotationStyle:"at"};
  if(has("c","h"))return {languageLabel:"C",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"none"};
  if(has("cc","cpp","cxx","hpp","hh","hxx","c++"))return {languageLabel:"C++",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"none"};
  if(has("swift"))return {languageLabel:"Swift",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"at"};
  if(has("scala","sc"))return {languageLabel:"Scala",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"at"};
  if(has("groovy","gradle"))return {languageLabel:"Groovy",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"at"};
  if(has("php"))return {languageLabel:"PHP",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"hash-bracket"};
  if(has("rb","ruby"))return {languageLabel:"Ruby",docStyle:"hash-line",linePrefix:"# ",annotationStyle:"none"};
  if(has("sh","bash","zsh","shell","shellscript","makefile","mk"))return {languageLabel:"Shell",docStyle:"hash-line",linePrefix:"# ",annotationStyle:"none"};
  if(has("yaml","yml"))return {languageLabel:"YAML",docStyle:"hash-line",linePrefix:"# ",annotationStyle:"none"};
  if(has("toml"))return {languageLabel:"TOML",docStyle:"hash-line",linePrefix:"# ",annotationStyle:"none"};
  if(has("sql"))return {languageLabel:"SQL",docStyle:"dash-line",linePrefix:"-- ",annotationStyle:"none"};
  if(has("lua"))return {languageLabel:"Lua",docStyle:"dash-line",linePrefix:"-- ",annotationStyle:"none"};
  if(has("html","htm","xml","svg","vue","svelte"))return {languageLabel:"HTML/XML",docStyle:"html-comment",linePrefix:null,annotationStyle:"none"};
  if(has("css","scss","less"))return {languageLabel:"CSS",docStyle:"block-only",linePrefix:null,annotationStyle:"none"};
  return {languageLabel:languageId||"Code",docStyle:"c-doc",linePrefix:"// ",annotationStyle:"none"};
}

function isAnnotationLine(trimmed:string,style:CommentAnnotationStyle):boolean {
  if(!trimmed)return false;
  switch(style){
    case "at":return /^@[A-Za-z_][\w.]*/.test(trimmed);
    case "hash-bracket":return trimmed.startsWith("#[")&&trimmed.endsWith("]");
    case "bracket":return trimmed.startsWith("[")&&trimmed.endsWith("]")&&!trimmed.startsWith("[[");
    case "none":return false;
  }
}

const CLASS_PATTERNS=[
  /^(?:export\s+)?(?:default\s+)?(?:public|private|protected|internal|abstract|final|sealed|open|data|value|enum|static|declare|\s)*(?:class|interface|object|record|struct|enum|trait|protocol|type\s+\w+\s*=)\b/,
  /^type\s+[A-Za-z_]\w*\s+(?:struct|interface)\b/
];

const METHOD_PATTERNS=[
  /^(?:export\s+)?(?:default\s+)?(?:public|private|protected|internal|static|final|abstract|override|open|suspend|inline|operator|infix|tailrec|external|async|virtual|new|unsafe|pub(?:\([^)]*\))?|\s)*(?:fun|func|function|def|fn|sub)\s+[A-Za-z_]/,
  /^(?:public|private|protected|internal|static|final|abstract|override|async|synchronized|virtual|native|\s)+[\w<>,[\].?]+\s+[A-Za-z_]\w*\s*\(/,
  /^(?:export\s+)?(?:const|let|var)\s+[A-Za-z_]\w*\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_]\w*)\s*=>/
];

export function classifyCommentTarget(text:string,style:CommentStyle):Exclude<CommentTargetKind,"auto"> {
  const firstCodeLine=text.split(/\r?\n/)
    .map(line=>line.trim())
    .find(line=>line&&!isAnnotationLine(line,style.annotationStyle)&&!line.startsWith("//")&&!line.startsWith("#")&&!line.startsWith("/*")&&!line.startsWith("*"));
  if(!firstCodeLine)return "line";
  if(CLASS_PATTERNS.some(re=>re.test(firstCodeLine)))return "class";
  if(METHOD_PATTERNS.some(re=>re.test(firstCodeLine)))return "method";
  return "line";
}

function splitDocLines(documentText:string):DocLine[] {
  const lines:DocLine[]=[];
  let start=0;
  for(let i=0;i<documentText.length;i++){
    const ch=documentText[i];
    if(ch==="\n"){
      const end=i>0&&documentText[i-1]==="\r"?i-1:i;
      lines.push({start,end,text:documentText.slice(start,end)});
      start=i+1;
    }
  }
  lines.push({start,end:documentText.length,text:documentText.slice(start)});
  return lines;
}

function lineIndexAt(lines:DocLine[],offset:number):number {
  const clamped=Math.max(0,offset);
  for(let i=0;i<lines.length;i++){
    if(i===lines.length-1||clamped<=lines[i].end)return i;
  }
  return Math.max(0,lines.length-1);
}

function leadingIndent(line:string):string {
  let end=0;
  while(end<line.length&&(line[end]===" "||line[end]==="\t"))end++;
  return line.slice(0,end);
}

function findPythonBodyPlacement(lines:DocLine[],startLine:number):{
  insertLine:number;insertOffset:number;indent:string;needsLeadingNewline:boolean;
}|null {
  let colonLine=-1;
  let parenDepth=0;
  for(let i=startLine;i<Math.min(lines.length,startLine+MAX_PYTHON_SIGNATURE_LOOKAHEAD);i++){
    const raw=lines[i].text;
    const code=raw.split("#")[0];
    for(const ch of code){
      if(ch==="("||ch==="["||ch==="{")parenDepth++;
      else if(ch===")"||ch==="]"||ch==="}")parenDepth=Math.max(0,parenDepth-1);
    }
    if(parenDepth===0&&code.trimEnd().endsWith(":")){
      colonLine=i;
      break;
    }
  }
  if(colonLine<0)return null;
  const sigIndent=leadingIndent(lines[startLine].text);
  if(colonLine+1<lines.length){
    const next=lines[colonLine+1];
    const nextIndent=leadingIndent(next.text);
    const bodyIndent=next.text.trim()&&nextIndent.length>sigIndent.length?nextIndent:sigIndent+"    ";
    return {insertLine:colonLine+1,insertOffset:next.start,indent:bodyIndent,needsLeadingNewline:false};
  }
  return {insertLine:colonLine+1,insertOffset:lines[colonLine].end,indent:sigIndent+"    ",needsLeadingNewline:true};
}

export function resolveCommentPlan(
  documentText:string,
  selectionStart:number,
  selectionEnd:number,
  fileName:string,
  languageId:string,
  requestedKind:CommentTargetKind="auto"
):CommentPlan {
  const style=resolveCommentStyle(fileName,languageId);
  const lines=splitDocLines(documentText);
  const startLine=lineIndexAt(lines,selectionStart);
  const adjustedEnd=selectionEnd>selectionStart&&selectionEnd>0&&documentText[selectionEnd-1]==="\n"?selectionEnd-1:selectionEnd;
  const endLine=Math.max(startLine,lineIndexAt(lines,adjustedEnd));
  const rawSelection=documentText.slice(selectionStart,selectionEnd);
  const fullLinesText=lines.slice(startLine,endLine+1).map(l=>l.text).join("\n");
  const targetText=(rawSelection.trim()?rawSelection:fullLinesText).trimEnd();
  // Use the full enclosing lines for heuristic classification so partial selections on a declaration line still detect class/method.
  const detectedKind=classifyCommentTarget(fullLinesText,style);
  const effectiveKind=requestedKind==="auto"?detectedKind:requestedKind;

  let insertLine=startLine;
  let annotationsIncluded=false;
  if((effectiveKind==="class"||effectiveKind==="method")&&style.annotationStyle!=="none"){
    while(insertLine>0&&isAnnotationLine(lines[insertLine-1].text.trim(),style.annotationStyle)){
      insertLine--;
      annotationsIncluded=true;
    }
  }

  let placement:CommentPlacement="before-line";
  let insertOffset=lines[insertLine].start;
  let indent=leadingIndent(lines[insertLine].text);
  let needsLeadingNewline=false;

  const usesDocstring=style.docStyle==="python-docstring"&&(effectiveKind==="class"||effectiveKind==="method");
  if(usesDocstring){
    let defLine=startLine;
    while(defLine<=endLine&&isAnnotationLine(lines[defLine].text.trim(),style.annotationStyle))defLine++;
    const body=findPythonBodyPlacement(lines,defLine);
    if(body){
      placement="after-line";
      insertLine=body.insertLine;
      insertOffset=body.insertOffset;
      indent=body.indent;
      needsLeadingNewline=body.needsLeadingNewline;
    }
  }

  const effectiveDocStyle:CommentDocStyle=
    style.docStyle==="python-docstring"&&placement==="before-line"?"hash-line":style.docStyle;

  const anchorStartLine=Math.min(insertLine,startLine);
  const anchorEndLine=Math.max(endLine,placement==="after-line"?Math.max(0,insertLine-1):startLine);
  const anchorStartOffset=lines[anchorStartLine].start;
  const anchorEndOffset=lines[anchorEndLine].end;
  const anchorPreviewText=documentText.slice(anchorStartOffset,anchorEndOffset);

  const ctxFrom=Math.max(0,startLine-COMMENT_CONTEXT_RADIUS);
  const ctxTo=Math.min(lines.length-1,endLine+COMMENT_CONTEXT_RADIUS);
  const ctxLines:string[]=[];
  for(let i=ctxFrom;i<=ctxTo;i++){
    const mark=i>=startLine&&i<=endLine?">>>":"   ";
    ctxLines.push(`${mark} ${i+1}: ${lines[i].text.slice(0,COMMENT_MAX_CONTEXT_LINE)}`);
  }

  return {
    fileName,style,effectiveDocStyle,detectedKind,effectiveKind,
    targetStartLine:startLine,targetEndLine:endLine,insertLine,insertOffset,
    placement,needsLeadingNewline,anchorStartOffset,anchorEndOffset,
    indent,targetText,anchorPreviewText,nearbyContext:ctxLines.join("\n"),annotationsIncluded
  };
}

export function buildCommentPrompt(plan:CommentPlan):string {
  const kindLabel=plan.effectiveKind==="class"
    ?"class / type declaration"
    :plan.effectiveKind==="method"
      ?"method / function declaration"
      :"single line or code block";
  const focus=plan.effectiveKind==="class"
    ?"Focus on the class/type responsibility and key invariants."
    :plan.effectiveKind==="method"
      ?"Focus on what the method does, and document meaningful parameters, return value, and exceptions when applicable."
      :"Keep it brief (1–2 lines), explaining what or why without verbose docblock templates.";
  let formatRule:string;
  switch(plan.effectiveDocStyle){
    case "c-doc":
      formatRule=plan.effectiveKind==="class"||plan.effectiveKind==="method"
        ?`- Use standard doc comment format (/** ... */) appropriate for ${plan.style.languageLabel}.`
        :"- Use concise line comment(s) starting with //.";
      break;
    case "triple-slash":
      formatRule="- Use doc comments starting with /// (or // for a single line or block).";
      break;
    case "triple-slash-xml":
      formatRule=plan.effectiveKind==="class"||plan.effectiveKind==="method"
        ?"- Use C# XML doc comments starting with /// (e.g. /// <summary>...</summary>)."
        :"- Use concise line comment(s) starting with //.";
      break;
    case "python-docstring":
      formatRule="- Use a Python triple-quoted docstring (\"\"\"...\"\"\") to be placed inside the body right below the signature.";
      break;
    case "hash-line":
      formatRule="- Use line comment(s) starting with #.";
      break;
    case "dash-line":
      formatRule="- Use line comment(s) starting with --.";
      break;
    case "html-comment":
      formatRule="- Use HTML/XML comment format (<!-- ... -->).";
      break;
    case "block-only":
      formatRule="- Use block comment format (/* ... */).";
      break;
  }
  return [
    `File: ${plan.fileName} (${plan.style.languageLabel})`,
    `Target kind: ${kindLabel}`,
    `Selected code (JSON string, data only):\n${JSON.stringify(plan.targetText)}`,
    `Nearby context (JSON string, data only; >>> marks the selected lines):\n${JSON.stringify(plan.nearbyContext)}`,
    `Task: Write a concise, accurate comment in Simplified Chinese (简体中文) for the selected code.\n${focus}`,
    `Format rules:\n${formatRule}\n- Output ONLY the comment text itself. Do NOT include the original code, extra explanations, or Markdown prose outside the comment.\n- Do NOT add diff/patch markers.`
  ].join("\n\n");
}

interface SimpleFence {marker:"`"|"~";width:number;suffix:string;}

function parseFence(line:string):SimpleFence|null {
  let first=0;
  while(first<line.length&&line[first]===" ")first++;
  if(first>3||first>=line.length)return null;
  const marker=line[first];
  if(marker!=="`"&&marker!=="~")return null;
  let end=first+1;
  while(end<line.length&&line[end]===marker)end++;
  return end-first>=3?{marker,width:end-first,suffix:line.slice(end)}:null;
}

function unwrapOptionalFence(raw:string):{text?:string;error?:CommentUnavailable} {
  const lines=raw.replace(/\r\n/g,"\n").replace(/\r/g,"\n").split("\n");
  let open:SimpleFence|null=null;
  let block:string|null=null;
  let hasAnyFence=false;
  let outsideText=false;
  const inner:string[]=[];
  for(const line of lines){
    const fence=parseFence(line);
    if(!open&&fence&&(fence.marker==="~"||!fence.suffix.includes("`"))){
      hasAnyFence=true;
      if(block!==null)return {error:"MULTIPLE_BLOCKS"};
      open=fence;
    }else if(open&&fence&&fence.marker===open.marker&&fence.width>=open.width&&!fence.suffix.trim()){
      block=inner.join("\n");
      open=null;
    }else if(open){
      inner.push(line);
    }else if(line.trim()){
      outsideText=true;
    }
  }
  if(!hasAnyFence)return {text:raw.replace(/\r\n/g,"\n").replace(/\r/g,"\n").trim()};
  if(open)return {error:"UNCLOSED_BLOCK"};
  if(block===null)return {error:"NOT_FENCED"};
  if(outsideText)return {error:"OUTSIDE_TEXT"};
  return {text:block};
}

function normalizeCommentIndentation(text:string,indent:string):string {
  const rawLines=text.split("\n");
  while(rawLines.length&&!rawLines[0].trim())rawLines.shift();
  while(rawLines.length&&!rawLines[rawLines.length-1].trim())rawLines.pop();
  if(!rawLines.length)return "";
  let minIndent=Infinity;
  for(const line of rawLines){
    if(!line.trim())continue;
    minIndent=Math.min(minIndent,leadingIndent(line).length);
  }
  const strip=Number.isFinite(minIndent)?minIndent:0;
  return rawLines.map(line=>line.trim()?indent+line.slice(strip):"").join("\n");
}

function isValidBlockComment(lines:string[],open:string,close:string):boolean {
  const nonBlank=lines.filter(l=>l.trim());
  if(!nonBlank.length)return false;
  const first=nonBlank[0].trim();
  const last=nonBlank[nonBlank.length-1].trim();
  if(!first.startsWith(open)||!last.endsWith(close))return false;
  if(nonBlank.length===1)return first.length>=open.length+close.length&&first.indexOf(close,open.length)===first.length-close.length;
  for(let i=0;i<nonBlank.length;i++){
    const trimmed=nonBlank[i].trim();
    if(i===0&&trimmed.slice(open.length).includes(close))return false;
    if(i>0&&i<nonBlank.length-1&&trimmed.includes(close))return false;
    if(i===nonBlank.length-1&&trimmed.indexOf(close)+close.length!==trimmed.length)return false;
  }
  return true;
}

function isValidPythonDocstring(lines:string[]):boolean {
  const nonBlank=lines.filter(l=>l.trim());
  if(!nonBlank.length)return false;
  const first=nonBlank[0].trim();
  const quote=first.startsWith("\"\"\"")?"\"\"\"":first.startsWith("'''")?"'''":null;
  if(!quote)return false;
  const last=nonBlank[nonBlank.length-1].trim();
  if(!last.endsWith(quote))return false;
  if(nonBlank.length===1)return first.length>=quote.length*2&&first.indexOf(quote,quote.length)===first.length-quote.length;
  for(let i=0;i<nonBlank.length;i++){
    const trimmed=nonBlank[i].trim();
    if(i===0&&trimmed.slice(quote.length).includes(quote))return false;
    if(i>0&&i<nonBlank.length-1&&trimmed.includes(quote))return false;
    if(i===nonBlank.length-1&&trimmed.indexOf(quote)+quote.length!==trimmed.length)return false;
  }
  return true;
}

function isValidCommentLines(normalized:string,docStyle:CommentDocStyle):boolean {
  const lines=normalized.split("\n");
  const nonBlank=lines.filter(l=>l.trim());
  if(!nonBlank.length)return false;
  switch(docStyle){
    case "c-doc":
      return nonBlank.every(l=>l.trimStart().startsWith("//"))||isValidBlockComment(lines,"/*","*/");
    case "triple-slash":
      return nonBlank.every(l=>{const t=l.trimStart();return t.startsWith("///")||t.startsWith("//!")||t.startsWith("//");})||isValidBlockComment(lines,"/*","*/");
    case "triple-slash-xml":
      return nonBlank.every(l=>{const t=l.trimStart();return t.startsWith("///")||t.startsWith("//");})||isValidBlockComment(lines,"/*","*/");
    case "python-docstring":
      return isValidPythonDocstring(lines);
    case "hash-line":
      return nonBlank.every(l=>l.trimStart().startsWith("#"));
    case "dash-line":
      return nonBlank.every(l=>l.trimStart().startsWith("--"));
    case "html-comment":
      return isValidBlockComment(lines,"<!--","-->");
    case "block-only":
      return isValidBlockComment(lines,"/*","*/");
  }
}

export function extractCommentText(raw:string,reason:string,plan:CommentPlan):CommentResult {
  if(reason!=="stop")return {ok:false,reason:"INCOMPLETE"};
  if(!raw.trim())return {ok:false,reason:"EMPTY"};
  const unwrapped=unwrapOptionalFence(raw);
  if(unwrapped.error)return {ok:false,reason:unwrapped.error};
  const normalized=normalizeCommentIndentation(unwrapped.text??"",plan.indent);
  if(!normalized.trim())return {ok:false,reason:"EMPTY"};
  if(!isValidCommentLines(normalized,plan.effectiveDocStyle))return {ok:false,reason:"NOT_COMMENT"};
  const insertText=plan.placement==="after-line"&&plan.needsLeadingNewline?`\n${normalized}`:`${normalized}\n`;
  return {ok:true,displayText:normalized,insertText};
}

export function formatCommentPreview(plan:CommentPlan,generatedComment:string,maxAnchorLines=5):string {
  const commentLines=generatedComment.replace(/\n+$/,"");
  const sourceLines=plan.anchorPreviewText.split("\n");
  const snippet=sourceLines.slice(0,maxAnchorLines).join("\n")+(sourceLines.length>maxAnchorLines?"\n…":"");
  if(plan.placement==="before-line"){
    return commentLines?`${commentLines}\n${snippet}`:snippet;
  }
  return commentLines?`${snippet}\n${commentLines}`:snippet;
}

export function commentUnavailableHint(reason:CommentUnavailable):string {
  switch(reason){
    case "INCOMPLETE":return "回复未完整结束，仅可复制或重新生成。";
    case "EMPTY":return "未返回有效注释内容。";
    case "NOT_FENCED":
    case "OUTSIDE_TEXT":
    case "MULTIPLE_BLOCKS":
    case "UNCLOSED_BLOCK":return "返回格式包含多余代码块或说明，仅可复制或重新生成。";
    case "NOT_COMMENT":return "返回内容不是合法的注释语法，请重新生成。";
  }
}
