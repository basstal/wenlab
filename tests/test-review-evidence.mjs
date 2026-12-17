// tests/test-review-evidence.mjs — T004（003-retain-case-evidence，Phase 3 / US1 Tests）指针与批次契约测试。
//
// 本文件把 specs/003-retain-case-evidence/contracts/review-evidence-cli.md 与
// data-model.md 的「交接指针」和「批次目录」契约编码为可执行断言，直接导入并覆盖
// Phase 2 已完成的基元（T002/T003）：
//   - src/review/evidence-batch.mjs：validateHandoffPointer / resolveBatchDirFromDraft；
//   - src/review/evidence-store.mjs：BATCH_* 常量与 createBatchStore / writeBatchFile
//     等批次原语。
//
// 覆盖场景（对应任务 T004）：
//   1. 合法指针：JSON 唯一字段 draft 指向已存在的 work.md 绝对路径 → 校验通过，
//      批次目录为该文件父目录；
//   2. 多字段拒绝：额外字段（runId/root/commit 等）→ 失败且不写批次目录；
//   3. 文件名拒绝：指向 draft.md/report.md 等非 work.md → 失败；
//   4. 路径不存在、相对路径、指针非法 JSON → 失败；
//   5. 产物不得写出批次目录：../outside.md、绝对路径逃逸、cases/../../escape.md
//      被拒绝且目标位置无文件；
//   6. original.md 不被工作稿覆盖：相同字节可复用，不同字节写入被拒绝且原字节保持不变。
//
// T002/T003 已完成，本文件断言只测这两个基元，因此应全部通过（退出码 0）。
// capture/validate/reconcile/compose 等命令体属于 T006+ 的实现范围，旧 --root/accept
// 命令面尚未切到批次目录的行为差异不在本文件断言（命令面契约测试归 T005 等任务）。
//
// 运行：node ./tests/test-review-evidence.mjs
// 退出码：0 = 全部契约场景通过；1 = 存在失败（T002/T003 基元回归）。
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  POINTER_ERRORS,
  POINTER_FAILURE_EXIT_CODE,
  resolveBatchDirFromDraft,
  validateHandoffPointer,
} from "../src/review/evidence-batch.mjs";
import {
  BATCH_ARTIFACTS,
  BATCH_CASES_DIR,
  BATCH_CONTEXT_NAME,
  BATCH_FILES,
  BATCH_ORIGINAL_NAME,
  BATCH_RECONCILE_NAME,
  BATCH_REPORT_NAME,
  BATCH_REVIEW_SUMMARY_NAME,
  BATCH_TRACE_NAME,
  BATCH_WORK_NAME,
  EvidenceStoreError,
  assertInsideBatch,
  createBatchStore,
  isBatchArtifactName,
  isBatchFileName,
  isInsideBatch,
  readBatchFile,
  resolveBatchCasePath,
  resolveBatchPath,
  writeBatchCaseFile,
  writeBatchFile,
} from "../src/review/evidence-store.mjs";
import { assert, assertEqual, repoRoot, writeFile } from "./test-support.mjs";

const FIXTURE_DIR = path.join(repoRoot, "tests", "fixtures", "review-evidence");
const ORIGINAL_FIXTURE = path.join(FIXTURE_DIR, "c2-original.md");

const tempRoot = path.join(repoRoot, ".tmp", `review-evidence-t004-${crypto.randomUUID()}`);
const results = [];

async function scenario(name, fn) {
  try {
    await fn();
    results.push({ name, status: "PASS" });
    console.log(`PASS: ${name}`);
  } catch (failure) {
    results.push({ name, status: "FAIL", failure });
    console.log(`FAIL: ${name}`);
    console.log(`      ${failure instanceof Error ? failure.message : String(failure)}`);
  }
}

async function fileExists(filePath) {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}

/** 断言指针校验失败并返回失败结果；失败必须映射退出码 1 与指定错误码。 */
async function expectPointerFailure(pointerPath, expectedCode, note) {
  const result = await validateHandoffPointer(pointerPath);
  assertEqual(result.ok, false, `${note}：指针必须判定为失败`);
  assertEqual(result.exitCode, POINTER_FAILURE_EXIT_CODE, `${note}：指针失败必须映射退出码 1`);
  assertEqual(result.code, expectedCode, `${note}：指针失败错误码必须匹配`);
  return result;
}

/** 断言批次原语抛出指定错误码的 EvidenceStoreError。 */
async function expectEvidenceError(action, expectedCode, note) {
  let caught = null;
  try {
    await action();
  } catch (failure) {
    caught = failure;
  }
  assert(caught instanceof EvidenceStoreError, `${note}：必须抛出 EvidenceStoreError`);
  assertEqual(caught.code, expectedCode, `${note}：错误码必须匹配`);
  return caught;
}

// ---------------------------------------------------------------------------
// 契约场景
// ---------------------------------------------------------------------------

try {
  await fs.mkdir(tempRoot, { recursive: true });

  // -- 交接指针契约（T002）--------------------------------------------------

  await scenario(
    "指针契约：只含 draft、指向已存在 work.md 的合法指针通过，批次目录为其父目录",
    async () => {
      const batchDir = path.join(tempRoot, "pointer-legal", "batch");
      await fs.mkdir(batchDir, { recursive: true });
      const workPath = path.join(batchDir, BATCH_WORK_NAME);
      await writeFile(workPath, "C1. 示例工作稿。\n");
      // 指针文件可以位于批次目录之外（review-evidence-cli.md「交接指针」）。
      const pointerDir = path.join(tempRoot, "pointer-legal", "pointers");
      await fs.mkdir(pointerDir, { recursive: true });
      const pointerPath = path.join(pointerDir, "handoff.json");
      await writeFile(pointerPath, JSON.stringify({ draft: workPath }, null, 2));

      const result = await validateHandoffPointer(pointerPath);
      assertEqual(result.ok, true, "合法指针必须校验通过");
      assertEqual(result.exitCode, 0, "合法指针必须映射退出码 0");
      assertEqual(result.pointerPath, pointerPath, "结果必须回传指针路径");
      assertEqual(result.draftPath, workPath, "结果必须回传工作稿路径");
      assertEqual(result.batchDir, batchDir, "批次目录必须是工作稿的父目录");
      // 指针校验严格只读：批次目录内不得新增任何产物。
      assertEqual(
        (await fs.readdir(batchDir)).length,
        1,
        "指针校验不得在批次目录写入或改写任何文件"
      );
      assertEqual(
        (await fs.readdir(batchDir))[0],
        BATCH_WORK_NAME,
        "批次目录内唯一文件必须是 work.md"
      );

      const fromDraft = await resolveBatchDirFromDraft(workPath);
      assertEqual(fromDraft.ok, true, "--draft 解析必须通过");
      assertEqual(fromDraft.batchDir, batchDir, "--draft 解析的批次目录必须是工作稿父目录");
    }
  );

  await scenario(
    "指针契约：缺少 draft、非对象、非法 JSON、draft 非字符串均失败且不写批次目录",
    async () => {
      const pointerDir = path.join(tempRoot, "pointer-invalid");
      await fs.mkdir(pointerDir, { recursive: true });
      const batchDir = path.join(tempRoot, "pointer-invalid", "batch");
      const workPath = path.join(batchDir, BATCH_WORK_NAME);

      const missingDraft = path.join(pointerDir, "missing-draft.json");
      await writeFile(missingDraft, JSON.stringify({ other: workPath }, null, 2));
      await expectPointerFailure(missingDraft, POINTER_ERRORS.POINTER_MISSING_DRAFT, "缺少 draft");
      assert(!(await fileExists(batchDir)), "缺少 draft 时不得创建批次目录");

      const notObject = path.join(pointerDir, "not-object.json");
      await writeFile(notObject, JSON.stringify([workPath], null, 2));
      await expectPointerFailure(
        notObject,
        POINTER_ERRORS.POINTER_NOT_OBJECT,
        "指针不是 JSON 对象"
      );

      const invalidJson = path.join(pointerDir, "invalid.json");
      await writeFile(invalidJson, '{ "draft": ');
      await expectPointerFailure(invalidJson, POINTER_ERRORS.POINTER_INVALID_JSON, "指针非法 JSON");

      const notAString = path.join(pointerDir, "not-a-string.json");
      await writeFile(notAString, JSON.stringify({ draft: 42 }, null, 2));
      await expectPointerFailure(notAString, POINTER_ERRORS.DRAFT_NOT_A_STRING, "draft 非字符串");

      assert(!(await fileExists(batchDir)), "指针不合约定时不得创建批次目录");
    }
  );

  await scenario("指针契约：额外字段（runId/root/commit）拒绝且不写批次目录", async () => {
    const pointerDir = path.join(tempRoot, "pointer-extra");
    await fs.mkdir(pointerDir, { recursive: true });
    const batchDir = path.join(tempRoot, "pointer-extra", "batch");
    const workPath = path.join(batchDir, BATCH_WORK_NAME);
    for (const field of ["runId", "root", "commit"]) {
      const pointerPath = path.join(pointerDir, `${field}.json`);
      await writeFile(pointerPath, JSON.stringify({ draft: workPath, [field]: "demo" }, null, 2));
      const result = await expectPointerFailure(
        pointerPath,
        POINTER_ERRORS.POINTER_UNEXPECTED_FIELDS,
        `额外字段 ${field}`
      );
      assert(
        result.reason.includes(field),
        `失败原因必须定位到额外字段 ${field}（实际：${result.reason}）`
      );
    }
    // 同时带多个额外字段同样拒绝。
    const combined = path.join(pointerDir, "combined.json");
    await writeFile(
      combined,
      JSON.stringify({ draft: workPath, runId: "r", root: "x", commit: "c" }, null, 2)
    );
    await expectPointerFailure(
      combined,
      POINTER_ERRORS.POINTER_UNEXPECTED_FIELDS,
      "同时带 runId/root/commit"
    );
    assert(!(await fileExists(batchDir)), "多字段指针不得创建批次目录");
  });

  await scenario(
    "指针契约：文件名不是 work.md（draft.md/report.md/review-summary.md）拒绝",
    async () => {
      const holder = path.join(tempRoot, "pointer-name");
      const candidatesDir = path.join(holder, "candidates");
      const pointerDir = path.join(holder, "pointers");
      await fs.mkdir(candidatesDir, { recursive: true });
      await fs.mkdir(pointerDir, { recursive: true });
      for (const name of ["draft.md", "report.md", "review-summary.md"]) {
        const target = path.join(candidatesDir, name);
        await writeFile(target, "# 非工作稿\n");
        const before = (await fs.readdir(candidatesDir)).join(",");
        const pointerPath = path.join(pointerDir, `${name}.json`);
        await writeFile(pointerPath, JSON.stringify({ draft: target }, null, 2));
        await expectPointerFailure(pointerPath, POINTER_ERRORS.DRAFT_NOT_WORK_MD, `文件名 ${name}`);
        // 校验只读：候选批次目录内除既有文件外不得出现新产物。
        assertEqual(
          (await fs.readdir(candidatesDir)).join(","),
          before,
          `${name}：校验不得在候选批次目录写入任何文件`
        );
        // --draft 参数解析与指针共用同一套 work.md 规则。
        const fromDraft = await resolveBatchDirFromDraft(target);
        assertEqual(fromDraft.ok, false, `${name}：--draft 解析也必须拒绝`);
        assertEqual(
          fromDraft.code,
          POINTER_ERRORS.DRAFT_NOT_WORK_MD,
          `${name}：--draft 解析错误码一致`
        );
      }
    }
  );

  await scenario("指针契约：路径不存在与相对路径拒绝且不写批次目录", async () => {
    const pointerDir = path.join(tempRoot, "pointer-path");
    await fs.mkdir(pointerDir, { recursive: true });
    const batchDir = path.join(tempRoot, "pointer-path", "batch");
    const missingWork = path.join(batchDir, BATCH_WORK_NAME);

    const missingPath = path.join(pointerDir, "missing.json");
    await writeFile(missingPath, JSON.stringify({ draft: missingWork }, null, 2));
    await expectPointerFailure(
      missingPath,
      POINTER_ERRORS.DRAFT_PATH_NOT_EXISTS,
      "draft 路径不存在"
    );
    assert(!(await fileExists(batchDir)), "draft 路径不存在时不得创建批次目录");

    const relativePath = path.join(pointerDir, "relative.json");
    await writeFile(relativePath, JSON.stringify({ draft: "relative/work.md" }, null, 2));
    await expectPointerFailure(relativePath, POINTER_ERRORS.DRAFT_NOT_ABSOLUTE, "draft 相对路径");

    const relativeResolve = await resolveBatchDirFromDraft("relative/work.md");
    assertEqual(relativeResolve.ok, false, "--draft 相对路径必须拒绝");
    assertEqual(
      relativeResolve.code,
      POINTER_ERRORS.DRAFT_NOT_ABSOLUTE,
      "--draft 相对路径错误码一致"
    );
  });

  // -- 批次契约（T003）-----------------------------------------------------

  await scenario("批次契约：固定产物清单与名称常量符合契约", async () => {
    assertEqual(
      BATCH_FILES.join(","),
      "original.md,work.md,context.json,trace.md,reconcile.json,report.md,review-summary.md",
      "批次固定文件白名单必须与契约一致"
    );
    assertEqual(BATCH_CASES_DIR, "cases", "案例目录名必须为 cases");
    assertEqual(
      BATCH_ARTIFACTS.join(","),
      `${BATCH_FILES.join(",")},cases`,
      "批次完整清单必须为七个固定文件加 cases/"
    );
    assertEqual(BATCH_ORIGINAL_NAME, "original.md", "原稿名称常量");
    assertEqual(BATCH_WORK_NAME, "work.md", "工作稿名称常量");
    assertEqual(BATCH_CONTEXT_NAME, "context.json", "上下文名称常量");
    assertEqual(BATCH_TRACE_NAME, "trace.md", "留痕名称常量");
    assertEqual(BATCH_RECONCILE_NAME, "reconcile.json", "对账证据名称常量");
    assertEqual(BATCH_REPORT_NAME, "report.md", "正式报告名称常量");
    assertEqual(BATCH_REVIEW_SUMMARY_NAME, "review-summary.md", "综述名称常量");
    assert(
      BATCH_FILES.every((name) => isBatchFileName(name)),
      "固定文件均须通过白名单判定"
    );
    assert(
      BATCH_ARTIFACTS.every((name) => isBatchArtifactName(name)),
      "完整清单均须通过白名单判定"
    );
  });

  await scenario("批次契约：固定产物写入批次目录内，白名单外文件名拒绝", async () => {
    const batchDir = path.join(tempRoot, "batch-write");
    const store = await createBatchStore(batchDir);
    assertEqual(store.root, path.resolve(batchDir), "批次存储根必须为解析后的批次目录");
    assertEqual(store.casesDir, path.join(store.root, BATCH_CASES_DIR), "案例目录必须位于批次内");

    const names = [
      BATCH_ORIGINAL_NAME,
      BATCH_WORK_NAME,
      BATCH_CONTEXT_NAME,
      BATCH_TRACE_NAME,
      BATCH_RECONCILE_NAME,
      BATCH_REPORT_NAME,
      BATCH_REVIEW_SUMMARY_NAME,
    ];
    for (const [index, name] of names.entries()) {
      const written = await store.writeFile({ fileName: name, data: `内容-${index}\n` });
      assert(isInsideBatch(batchDir, written.path), `${name} 必须落在批次目录内`);
      assertEqual(assertInsideBatch(batchDir, written.path), written.path, `${name} 边界断言通过`);
      assert(await fileExists(written.path), `${name} 必须实际落盘`);
    }
    const caseFile = await store.writeCaseFile({ caseName: "demo.md", data: "# 案例\n" });
    assert(
      isInsideBatch(batchDir, caseFile.path) && caseFile.path.startsWith(store.casesDir + path.sep),
      "案例文件必须严格位于批次 cases/ 之下"
    );

    // 白名单外文件名（即使语义上合理）必须拒绝，且不落盘。
    await expectEvidenceError(
      () => store.writeFile({ fileName: "extra.md", data: "x" }),
      "EVIDENCE_INVALID_ARTIFACT",
      "白名单外文件名"
    );
    assert(!(await fileExists(path.join(batchDir, "extra.md"))), "白名单外文件名不得落盘");
  });

  await scenario(
    "批次契约：产物不得写出批次目录（../、绝对路径、cases/../../ 逃逸）且目标位置无文件",
    async () => {
      const parent = path.join(tempRoot, "batch-escape");
      const batchDir = path.join(parent, "batch");
      await fs.mkdir(batchDir, { recursive: true });
      await createBatchStore(batchDir);

      // 1) fileName="../outside.md"：白名单拒绝，<parent>/outside.md 不落盘。
      const siblingTarget = path.join(parent, "outside.md");
      await expectEvidenceError(
        () => writeBatchFile({ batchDir, fileName: "../outside.md", data: "x" }),
        "EVIDENCE_INVALID_ARTIFACT",
        "../outside.md 文件名"
      );
      assert(!(await fileExists(siblingTarget)), "../outside.md 不得写到批次目录之外");

      // 2) 绝对路径逃逸：绝对文件名、边界断言与固定产物解析均判定越界。
      await expectEvidenceError(
        () => writeBatchFile({ batchDir, fileName: siblingTarget, data: "x" }),
        "EVIDENCE_INVALID_ARTIFACT",
        "绝对路径文件名"
      );
      assert(!(await fileExists(siblingTarget)), "绝对路径文件名不得落到批次目录之外");
      assertEqual(isInsideBatch(batchDir, siblingTarget), false, "绝对路径目标必须判定为越界");
      await expectEvidenceError(
        () => assertInsideBatch(batchDir, siblingTarget),
        "EVIDENCE_PATH_OUTSIDE",
        "绝对路径边界断言"
      );
      await expectEvidenceError(
        () => resolveBatchPath(batchDir, siblingTarget),
        "EVIDENCE_INVALID_ARTIFACT",
        "绝对路径解析固定产物"
      );

      // 3) cases/ 内相对上跳：../ 与 ../../ 均逃出案例目录并被拒绝。
      await expectEvidenceError(
        () => writeBatchCaseFile({ batchDir, caseName: "../outside.md", data: "x" }),
        "EVIDENCE_PATH_OUTSIDE",
        "cases/../ 逃逸"
      );
      assert(!(await fileExists(path.join(batchDir, "outside.md"))), "cases/../ 不得写到批次根");
      await expectEvidenceError(
        () => writeBatchCaseFile({ batchDir, caseName: "../../escape.md", data: "x" }),
        "EVIDENCE_PATH_OUTSIDE",
        "cases/../../ 逃逸"
      );
      assert(
        !(await fileExists(path.join(parent, "escape.md"))),
        "cases/../../ 不得写到批次目录之外"
      );
      await expectEvidenceError(
        () => resolveBatchCasePath(batchDir, "../../escape.md"),
        "EVIDENCE_PATH_OUTSIDE",
        "resolveBatchCasePath 上跳"
      );

      // 逃逸被拒绝不影响批次目录内正常写入。
      const ok = await writeBatchFile({ batchDir, fileName: BATCH_TRACE_NAME, data: "trace\n" });
      assert(await fileExists(ok.path), "逃逸拒绝后批次目录内写入仍正常");
    }
  );

  await scenario("原稿保护：original.md 相同字节可复用，不同字节拒绝且原字节不变", async () => {
    const originating = await fs.readFile(ORIGINAL_FIXTURE);
    const batchDir = path.join(tempRoot, "batch-original");
    const store = await createBatchStore(batchDir);

    const first = await store.writeFile({ fileName: BATCH_ORIGINAL_NAME, data: originating });
    assertEqual(first.reused, false, "首次写入原稿不得标记为复用");
    assertEqual(first.fileName, BATCH_ORIGINAL_NAME, "写回文件名必须为 original.md");

    const second = await store.writeFile({ fileName: BATCH_ORIGINAL_NAME, data: originating });
    assertEqual(second.reused, true, "相同原稿字节必须复用已有版本");
    assertEqual(second.digest, first.digest, "复用必须命中同一版本");

    const different = Buffer.concat([originating, Buffer.from("\n", "utf8")]);
    await expectEvidenceError(
      () => writeBatchFile({ batchDir, fileName: BATCH_ORIGINAL_NAME, data: different }),
      "EVIDENCE_ORIGINAL_CONFLICT",
      "不同字节写入 original.md"
    );

    const preserved = await readBatchFile({ batchDir, fileName: BATCH_ORIGINAL_NAME });
    assert(preserved && preserved.equals(originating), "拒绝覆盖后原稿字节必须保持不变");

    // 工作稿与原始稿并存：工作稿换内容不覆盖原稿。
    const workText = (await fs.readFile(ORIGINAL_FIXTURE, "utf8")).replace("C2. P1 — ", "C2. ");
    const work = await writeBatchFile({ batchDir, fileName: BATCH_WORK_NAME, data: workText });
    assertEqual(work.fileName, BATCH_WORK_NAME, "工作稿必须写入 work.md");
    const afterWork = await readBatchFile({ batchDir, fileName: BATCH_ORIGINAL_NAME });
    assert(afterWork && afterWork.equals(originating), "写入工作稿后 original.md 仍必须是原始字节");
    const workBytes = await readBatchFile({ batchDir, fileName: BATCH_WORK_NAME });
    assertEqual(workBytes.toString("utf8"), workText, "工作稿内容必须完整落盘");
  });

  // -- 指针与批次组合 -------------------------------------------------------

  await scenario(
    "组合：合法指针解析出的批次目录可承载原始稿、工作稿与对账证据，且全部落在批次内",
    async () => {
      const batchDir = path.join(tempRoot, "pointer-integration", "batch");
      await fs.mkdir(batchDir, { recursive: true });
      const workPath = path.join(batchDir, BATCH_WORK_NAME);
      const originating = await fs.readFile(ORIGINAL_FIXTURE);
      const workText = (await fs.readFile(ORIGINAL_FIXTURE, "utf8")).replace("C2. P1 — ", "C2. ");
      await writeFile(workPath, workText);
      const pointerDir = path.join(tempRoot, "pointer-integration", "pointers");
      await fs.mkdir(pointerDir, { recursive: true });
      const pointerPath = path.join(pointerDir, "handoff.json");
      await writeFile(pointerPath, JSON.stringify({ draft: workPath }, null, 2));

      const validated = await validateHandoffPointer(pointerPath);
      assertEqual(validated.ok, true, "集成指针必须校验通过");
      const store = await createBatchStore(validated.batchDir);
      assertEqual(store.root, path.resolve(batchDir), "批次存储根必须等于指针推导的批次目录");

      const original = await store.writeFile({ fileName: BATCH_ORIGINAL_NAME, data: originating });
      assert(isInsideBatch(batchDir, original.path), "原始稿必须写在批次目录内");
      const contextBytes = Buffer.from(
        JSON.stringify({ reviewCommit: "43ab04f", scope: { documents: ["AGENTS.md"] } }, null, 2),
        "utf8"
      );
      const context = await store.writeFile({ fileName: BATCH_CONTEXT_NAME, data: contextBytes });
      assert(isInsideBatch(batchDir, context.path), "上下文必须写在批次目录内");
      const reconcile = await store.writeFile({
        fileName: BATCH_RECONCILE_NAME,
        data: JSON.stringify({ workDigest: "x", commit: "21e4adc" }, null, 2),
      });
      assert(isInsideBatch(batchDir, reconcile.path), "对账证据必须写在批次目录内");

      // 同一批次内重跑仍遵守原稿防覆盖：不同原稿被拒绝。
      await expectEvidenceError(
        () =>
          store.writeFile({
            fileName: BATCH_ORIGINAL_NAME,
            data: Buffer.from("不同原稿\n", "utf8"),
          }),
        "EVIDENCE_ORIGINAL_CONFLICT",
        "集成批次原稿防覆盖"
      );
      const preserved = await store.readFile({ fileName: BATCH_ORIGINAL_NAME });
      assert(preserved && preserved.equals(originating), "集成批次内原稿字节不得被后续写入改变");
    }
  );
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// 汇总与退出码
// ---------------------------------------------------------------------------

const passed = results.filter((result) => result.status === "PASS").length;
const failed = results.filter((result) => result.status === "FAIL");
console.log(`\n契约测试汇总：PASS ${passed}，FAIL ${failed.length}`);
if (failed.length > 0) {
  console.log("以下场景失败，说明 T002/T003 基元出现回归（本测试只断言已完成的基元契约）：");
  for (const failure of failed) {
    console.log(`  - ${failure.name}`);
  }
  process.exitCode = 1;
} else {
  console.log("全部批次与指针契约场景通过。");
  process.exitCode = 0;
}
