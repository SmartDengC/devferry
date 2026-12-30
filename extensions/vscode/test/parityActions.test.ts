import {describe,it,expect} from "vitest";
import {ChatContexts,ContextLimitError,MAX_CONTEXT_BYTES,MAX_CONTEXT_ITEMS} from "../src/chatContexts";
import {extractCodeReplacement,matchesInlineTarget,buildCaretContext,buildInlinePrompt} from "../src/inlineEditLogic";
import {
  resolveCommentStyle,classifyCommentTarget,resolveCommentPlan,
  extractCommentText,formatCommentPreview,buildCommentPrompt
} from "../src/addCommentLogic";
import {cleanCommitMessage,formatCommitDiff,buildCommitPrompt,MAX_DIFF_CHARS,MAX_DIFF_FILES} from "../src/commitMessageLogic";

describe("ChatContexts (VS Code)",()=>{
  it("deduplicates, detaches, scopes to session, and enforces item/byte limits",()=>{
    const ctx=new ChatContexts();
    const a={path:"src/a.ts",text:"const a = 1;",language:"typescript"};
    const b={path:"src/b.ts",text:"const b = 2;",language:"typescript"};
    expect(ctx.attach("s1",[a,a,b])).toHaveLength(2);
    expect(ctx.has("s1")).toBe(true);
    expect(ctx.has("s2")).toBe(false);
    expect(ctx.content("s1",[a,b],"explain")).toContain("Explicitly attached code snapshots");
    expect(()=>ctx.content("s1",[a],"explain")).toThrow();
    expect(ctx.detach("s1",a)).toEqual([b]);
    // Switching session resets previous session draft.
    expect(ctx.attach("s2",[a])).toEqual([a]);
    expect(ctx.has("s1")).toBe(false);

    const many=Array.from({length:MAX_CONTEXT_ITEMS+1},(_,i)=>({path:`f${i}.ts`,text:`const v${i}=${i};`}));
    expect(()=>ctx.attach("s3",many)).toThrow(ContextLimitError);
    expect(()=>ctx.attach("s4",[{path:"big.ts",text:"x".repeat(MAX_CONTEXT_BYTES)}])).toThrow(ContextLimitError);
  });
});

describe("inlineEditLogic",()=>{
  it("accepts only a single complete matching/unlabelled fenced block in edit mode",()=>{
    expect(extractCodeReplacement("```\nconst x = 2;\n```","edit","stop","typescript")).toEqual({ok:true,value:"const x = 2;"});
    expect(extractCodeReplacement("```ts\nconst x = 2;\n```","edit","stop","typescript")).toEqual({ok:true,value:"const x = 2;"});
    expect(extractCodeReplacement("```\nconst x = 2;\n```","ask","stop","typescript")).toEqual({ok:false,reason:"ASK_MODE"});
    expect(extractCodeReplacement("```\nconst x = 2;\n```","edit","length","typescript")).toEqual({ok:false,reason:"INCOMPLETE"});
    expect(extractCodeReplacement("Here:\n```\nconst x = 2;\n```","edit","stop","typescript")).toEqual({ok:false,reason:"OUTSIDE_TEXT"});
    expect(extractCodeReplacement("```\na\n```\n```\nb\n```","edit","stop","typescript")).toEqual({ok:false,reason:"MULTIPLE_BLOCKS"});
    expect(extractCodeReplacement("```diff\n-a\n+b\n```","edit","stop","typescript")).toEqual({ok:false,reason:"WRONG_LANGUAGE"});
    expect(extractCodeReplacement("```\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n```","edit","stop","typescript")).toEqual({ok:false,reason:"WRONG_LANGUAGE"});
    expect(extractCodeReplacement("```\nconst x = 2;","edit","stop","typescript")).toEqual({ok:false,reason:"UNCLOSED_BLOCK"});
    expect(extractCodeReplacement("const x = 2;","edit","stop","typescript")).toEqual({ok:false,reason:"NOT_FENCED"});
  });

  it("validates target snapshot and builds caret/selection prompts",()=>{
    const doc="line1\nconst a = 1;\nline3";
    const start=doc.indexOf("const a = 1;");
    const end=start+"const a = 1;".length;
    expect(matchesInlineTarget(doc,start,end,"const a = 1;",1,1)).toBe(true);
    expect(matchesInlineTarget(doc+"!",start,end,"const a = 1;",1,2)).toBe(true);
    expect(matchesInlineTarget(doc.replace("a = 1","a = 2"),start,end,"const a = 1;",1,2)).toBe(false);
    expect(matchesInlineTarget(doc,start,start,"",1,2)).toBe(false);
    expect(buildCaretContext(doc,start)).toContain(">>> 2: const a = 1;");
    expect(buildInlinePrompt({fileName:"a.ts",language:"typescript",selectedText:"const a = 1;",instruction:"refactor",mode:"edit"})).toContain("exactly one complete");
  });
});

describe("addCommentLogic",()=>{
  it("resolves multi-language styles and classifies class/method/line",()=>{
    const ts=resolveCommentStyle("app.ts","typescript");
    expect(ts.docStyle).toBe("c-doc");
    expect(classifyCommentTarget("export class UserService {}",ts)).toBe("class");
    expect(classifyCommentTarget("export async function fetchUser() {}",ts)).toBe("method");
    expect(classifyCommentTarget("const total = a + b;",ts)).toBe("line");
    expect(resolveCommentStyle("mod.py","python").docStyle).toBe("python-docstring");
    expect(resolveCommentStyle("lib.rs","rust").docStyle).toBe("triple-slash");
    expect(resolveCommentStyle("query.sql","sql").docStyle).toBe("dash-line");
  });

  it("moves insertion above decorators and places Python docstrings inside body",()=>{
    const tsDoc="@Injectable()\n@Singleton()\nexport class AuthService {\n}\n";
    const tsPlan=resolveCommentPlan(tsDoc,tsDoc.indexOf("export"),tsDoc.indexOf("export")+10,"auth.ts","typescript");
    expect(tsPlan.insertLine).toBe(0);
    expect(tsPlan.annotationsIncluded).toBe(true);
    const tsComment=extractCommentText("```ts\n/** 认证服务。 */\n```","stop",tsPlan);
    expect(tsComment).toEqual({ok:true,displayText:"/** 认证服务。 */",insertText:"/** 认证服务。 */\n"});
    expect(formatCommentPreview(tsPlan,"/** 认证服务。 */")).toContain("/** 认证服务。 */\n@Injectable()");
    expect(buildCommentPrompt(tsPlan)).toContain("Simplified Chinese");
    // Partial selection inside a class declaration line still classifies as class.
    const partialClassPlan=resolveCommentPlan(tsDoc,tsDoc.indexOf("AuthService"),tsDoc.indexOf("AuthService")+11,"auth.ts","typescript");
    expect(partialClassPlan.detectedKind).toBe("class");
    expect(partialClassPlan.insertLine).toBe(0);

    const pyDoc="def add(a, b):\n    return a + b\n";
    const pyPlan=resolveCommentPlan(pyDoc,0,10,"calc.py","python");
    expect(pyPlan.placement).toBe("after-line");
    expect(pyPlan.indent).toBe("    ");
    expect(extractCommentText("\"\"\"两数相加。\"\"\"","stop",pyPlan)).toEqual({
      ok:true,displayText:"    \"\"\"两数相加。\"\"\"",insertText:"    \"\"\"两数相加。\"\"\"\n"
    });
    expect(extractCommentText("const x = 1;","stop",tsPlan)).toEqual({ok:false,reason:"NOT_COMMENT"});
    expect(extractCommentText("// ok","length",tsPlan)).toEqual({ok:false,reason:"INCOMPLETE"});
  });
});

describe("commitMessageLogic",()=>{
  it("cleans fenced commit messages and bounds diff summaries",()=>{
    expect(cleanCommitMessage("```text\nfeat(ui): 优化样式\n\n- 调整间距\n```")).toBe("feat(ui): 优化样式\n\n- 调整间距");
    expect(cleanCommitMessage("  fix: 修复空指针  ")).toBe("fix: 修复空指针");
    const manyFiles=Array.from({length:MAX_DIFF_FILES+5},(_,i)=>({status:"Modified",path:`src/f${i}.ts`,diff:"+ ".repeat(100)+"a".repeat(800)}));
    const summary=formatCommitDiff(manyFiles);
    expect(summary.length).toBeLessThanOrEqual(MAX_DIFF_CHARS+40);
    expect(summary).toContain("more file(s)");
    expect(buildCommitPrompt(summary)).toContain("Conventional Commits");
  });
});
