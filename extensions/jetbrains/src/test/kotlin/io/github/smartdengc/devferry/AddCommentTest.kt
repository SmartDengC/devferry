package io.github.smartdengc.devferry

import org.junit.Assert.*
import org.junit.Test

class AddCommentTest {
    private val kotlinStyle = resolveCommentStyle("Demo.kt", "Kotlin")
    private val javaStyle = resolveCommentStyle("Demo.java", "Java")
    private val tsStyle = resolveCommentStyle("demo.ts", "TypeScript")
    private val pyStyle = resolveCommentStyle("demo.py", "Python")
    private val goStyle = resolveCommentStyle("demo.go", "Go")
    private val rustStyle = resolveCommentStyle("lib.rs", "Rust")
    private val csharpStyle = resolveCommentStyle("Program.cs", "C#")
    private val sqlStyle = resolveCommentStyle("query.sql", "SQL")
    private val shStyle = resolveCommentStyle("run.sh", "Shell Script")

    @Test fun classifiesClassesMethodsAndLinesAcrossLanguages() {
        assertEquals(CommentTargetKind.CLASS, classifyCommentTarget("public class UserService {", javaStyle))
        assertEquals(CommentTargetKind.CLASS, classifyCommentTarget("data class User(val id: String)", kotlinStyle))
        assertEquals(CommentTargetKind.CLASS, classifyCommentTarget("export interface ApiClient {", tsStyle))
        assertEquals(CommentTargetKind.CLASS, classifyCommentTarget("type Server struct {", goStyle))
        assertEquals(CommentTargetKind.CLASS, classifyCommentTarget("pub struct Config {", rustStyle))
        assertEquals(CommentTargetKind.CLASS, classifyCommentTarget("class OrderManager:", pyStyle))

        assertEquals(CommentTargetKind.METHOD, classifyCommentTarget("suspend fun loadUser(id: String): User {", kotlinStyle))
        assertEquals(CommentTargetKind.METHOD, classifyCommentTarget("public User findById(long id) {", javaStyle))
        assertEquals(CommentTargetKind.METHOD, classifyCommentTarget("export async function fetchAll(url: string) {", tsStyle))
        assertEquals(CommentTargetKind.METHOD, classifyCommentTarget("def compute_total(items):", pyStyle))
        assertEquals(CommentTargetKind.METHOD, classifyCommentTarget("func Handle(w http.ResponseWriter, r *http.Request) {", goStyle))
        assertEquals(CommentTargetKind.METHOD, classifyCommentTarget("pub fn parse(input: &str) -> Result<i32, Error> {", rustStyle))
        assertEquals(CommentTargetKind.METHOD, classifyCommentTarget("private async Task<int> RunAsync(string name) {", csharpStyle))

        assertEquals(CommentTargetKind.LINE_OR_BLOCK, classifyCommentTarget("val total = items.sumOf { it.price }", kotlinStyle))
        assertEquals(CommentTargetKind.LINE_OR_BLOCK, classifyCommentTarget("if (user == null) {", javaStyle))
        assertEquals(CommentTargetKind.LINE_OR_BLOCK, classifyCommentTarget("return computeTotal(items)", tsStyle))
        assertEquals(CommentTargetKind.LINE_OR_BLOCK, classifyCommentTarget("println(\"hello\")", kotlinStyle))
    }

    @Test fun classifiesMethodWithLeadingAnnotationOrComment() {
        val snippet = """
            @Override
            public void run() {
                work();
            }
        """.trimIndent()
        assertEquals(CommentTargetKind.METHOD, classifyCommentTarget(snippet, javaStyle))
    }

    @Test fun movesInsertOffsetAboveAdjacentAnnotationsForMethodAndClass() {
        val source = """
            class Foo {
                @Override
                @SuppressWarnings("unchecked")
                public void bar() {
                    doWork();
                }
            }
        """.trimIndent()
        val sigOffset = source.indexOf("public void bar()")
        val plan = resolveCommentPlan(source, "Foo.java", "Java", sigOffset, sigOffset)
        assertEquals(CommentTargetKind.METHOD, plan.effectiveKind)
        assertTrue(plan.annotationsIncluded)
        assertEquals(1, plan.insertLine)
        assertEquals("    ", plan.indent)
        assertEquals(source.indexOf("    @Override"), plan.insertOffset)
        assertTrue(plan.anchorPreviewText.trimStart().startsWith("@Override"))
    }

    @Test fun placesPythonDocstringInsideFunctionBodyWithProperIndent() {
        val source = """
            class Calc:
                def add(
                    self,
                    a: int,
                    b: int,
                ) -> int:
                    return a + b
        """.trimIndent()
        val defOffset = source.indexOf("def add")
        val plan = resolveCommentPlan(source, "calc.py", "Python", defOffset, defOffset)
        assertEquals(CommentTargetKind.METHOD, plan.effectiveKind)
        assertEquals(CommentPlacement.AFTER_LINE, plan.placement)
        assertEquals("        ", plan.indent)
        assertFalse(plan.needsLeadingNewline)
        assertEquals(source.indexOf("        return a + b"), plan.insertOffset)

        val result = extractCommentText("\"\"\"计算两个整数之和。\"\"\"", "stop", plan)
        assertTrue(result is CommentResult.Text)
        val text = result as CommentResult.Text
        assertEquals("        \"\"\"计算两个整数之和。\"\"\"\n", text.insertText)
    }

    @Test fun fallsBackToHashCommentForSingleLineOrIncompletePythonDef() {
        val source = "def f(): return 1"
        val plan = resolveCommentPlan(source, "tiny.py", "Python", 0, source.length)
        assertEquals(CommentPlacement.BEFORE_LINE, plan.placement)
        assertEquals(CommentDocStyle.HASH_LINE, plan.effectiveDocStyle)
        val result = extractCommentText("# 返回固定值 1", "stop", plan)
        assertEquals(CommentResult.Text("# 返回固定值 1", "# 返回固定值 1\n"), result)
    }

    @Test fun handlesTrailingNewlineInShiftDownSelection() {
        val source = "val a = 1\nval b = 2\nval c = 3"
        val start = source.indexOf("val a")
        val end = source.indexOf("val b") // column 0 of line 2
        val plan = resolveCommentPlan(source, "Demo.kt", "Kotlin", start, end)
        assertEquals(0, plan.targetStartLine)
        assertEquals(0, plan.targetEndLine)
        assertEquals("val a = 1", plan.targetText)
    }

    @Test fun validatesAndNormalizesExtractedComments() {
        val source = "class A {\n    fun greet(name: String): String = name\n}"
        val funOffset = source.indexOf("fun greet")
        val plan = resolveCommentPlan(source, "A.kt", "Kotlin", funOffset, funOffset)

        val fenced = "```kotlin\n/**\n * 返回问候语。\n */\n```"
        val ok = extractCommentText(fenced, "stop", plan) as CommentResult.Text
        assertEquals("    /**\n     * 返回问候语。\n     */", ok.displayText)
        assertEquals("    /**\n     * 返回问候语。\n     */\n", ok.insertText)

        assertEquals(CommentResult.Unavailable.INCOMPLETE, extractCommentText("// hi", "length", plan))
        assertEquals(CommentResult.Unavailable.EMPTY, extractCommentText("   \n  ", "stop", plan))
        assertEquals(CommentResult.Unavailable.OUTSIDE_TEXT, extractCommentText("说明：\n```\n// hi\n```", "stop", plan))
        assertEquals(CommentResult.Unavailable.MULTIPLE_BLOCKS, extractCommentText("```\n// a\n```\n```\n// b\n```", "stop", plan))
        assertEquals(CommentResult.Unavailable.UNCLOSED_BLOCK, extractCommentText("```\n// a", "stop", plan))
        assertEquals(CommentResult.Unavailable.NOT_COMMENT, extractCommentText("fun greet() = \"hi\"", "stop", plan))
        assertEquals(CommentResult.Unavailable.NOT_COMMENT, extractCommentText("/* ok */ val x = 1", "stop", plan))
    }

    @Test fun supportsSqlShellRustAndCsharpCommentFormats() {
        val sqlPlan = resolveCommentPlan("  SELECT * FROM users;", "q.sql", "SQL", 2, 2)
        assertEquals(CommentDocStyle.DASH_LINE, sqlPlan.effectiveDocStyle)
        assertTrue(extractCommentText("-- 查询所有用户", "stop", sqlPlan) is CommentResult.Text)

        val shPlan = resolveCommentPlan("echo hi", "run.sh", "Shell Script", 0, 0)
        assertEquals(CommentDocStyle.HASH_LINE, shPlan.effectiveDocStyle)
        assertTrue(extractCommentText("# 输出问候", "stop", shPlan) is CommentResult.Text)

        val rsPlan = resolveCommentPlan("pub fn add(a: i32) -> i32 { a }", "lib.rs", "Rust", 0, 0)
        assertEquals(CommentDocStyle.TRIPLE_SLASH, rsPlan.effectiveDocStyle)
        assertTrue(extractCommentText("/// 返回参数本身。", "stop", rsPlan) is CommentResult.Text)

        val csPlan = resolveCommentPlan("public class App {}", "App.cs", "C#", 0, 0)
        assertEquals(CommentDocStyle.TRIPLE_SLASH_XML, csPlan.effectiveDocStyle)
        assertTrue(extractCommentText("/// <summary>应用入口。</summary>", "stop", csPlan) is CommentResult.Text)
    }

    @Test fun promptSpecifiesSimplifiedChineseAndContainsJsonEncodedCode() {
        val plan = resolveCommentPlan("fun run() {}", "Run.kt", "Kotlin", 0, 0)
        val prompt = buildCommentPrompt(plan)
        assertTrue(prompt.contains("Simplified Chinese"))
        assertTrue(prompt.contains("/** ... */"))
        assertTrue(prompt.contains("\"fun run() {}\""))
    }

    @Test fun enterApplyGuardBlocksUnsafeStatesAndOpenDropdowns() {
        assertTrue(canApplyCommentWithEnter(generating = false, hasCandidate = true, targetCurrent = true, anyDropdownOpen = false))
        assertFalse(canApplyCommentWithEnter(generating = true, hasCandidate = true, targetCurrent = true, anyDropdownOpen = false))
        assertFalse(canApplyCommentWithEnter(generating = false, hasCandidate = false, targetCurrent = true, anyDropdownOpen = false))
        assertFalse(canApplyCommentWithEnter(generating = false, hasCandidate = true, targetCurrent = false, anyDropdownOpen = false))
        assertFalse(canApplyCommentWithEnter(generating = false, hasCandidate = true, targetCurrent = true, anyDropdownOpen = true))
    }

    @Test fun formatPreviewPlacesCommentOnExpectedSideOfAnchor() {
        val javaSource = "class A {\n    @Override\n    public void go() {}\n}"
        val javaPlan = resolveCommentPlan(javaSource, "A.java", "Java", javaSource.indexOf("public void go"), javaSource.indexOf("public void go"))
        val preview = formatCommentPreview(javaPlan, "    /** 执行 */")
        assertTrue(preview.startsWith("    /** 执行 */\n    @Override"))

        val pySource = "def go():\n    pass"
        val pyPlan = resolveCommentPlan(pySource, "a.py", "Python", 0, 0)
        val pyPreview = formatCommentPreview(pyPlan, "    \"\"\"执行。\"\"\"")
        assertEquals("def go():\n    \"\"\"执行。\"\"\"", pyPreview)
    }
}
