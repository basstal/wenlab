// tests/test-review-attribution.mjs — T022/T013（003-retain-case-evidence）案例归因契约与
// 验收测试（US2）。
//
// 本文件把 specs/003-retain-case-evidence/spec.md 的 US2 验收场景、FR-006~FR-008、
// SC-002 与 data-model.md 的「案例」实体编码为可执行断言，覆盖任务要求的六类落点、
// L3 范围、条文与技能差异、缺信息、冲突裁定未落实，以及需求变更后仍可追溯先前决定：
//   - 六类落点（SC-002）：L1 提升、L2 类型增量、L3 项目要求、路由登记、技能执行、无须持久修订；
//   - L3 范围（FR-007「项目 L3 适用范围」）：项目特有但未登记、对象超出项目 L3 声明适用范围；
//   - 条文与技能差异（US2 场景 2、FR-007）：条文允许但技能漏查例外/判错类型/漏加载/缺证据核验；
//   - 缺信息（FR-005/FR-011）：实际启用规范无法核对、条文与技能判别输入缺失 → 保持开放；
//   - 冲突裁定未落实（US2 场景 4、FR-008）：未裁定或已裁定未落实 → 保持开放，不自动写规范；
//   - 需求变更后仍可追溯先前决定（FR-004、数据模型）：caseId 稳定、历史追加不覆盖、重复提交幂等。
//
// 状态说明：T022 固化归因契约口径（契约参考 attributeCaseReference）；T023
// （evidence-cases.mjs）/ T024（evidence-attribution.mjs）已落地，实现契约场景转绿。
// T013 在本文件内补充 US2 的批次目录口径验收（T014 实现前的契约预期）：
//   - 案例读取只从批次目录的 cases/ 进行：用 evidence-store.mjs 的批次原语
//     在 .tmp/ 下创建批次的 work.md、trace.md、reconcile.json 与 cases/，
//     经 evidence-cases.mjs 的 collectCasesUnderRoot 从 cases/ 读回案例，按
//     caseId 找回并核对归因落点；
//   - 归因与案例回查不依赖 src/review/evidence-acceptance.mjs 或其接收/例外
//     记录：完全没有 acceptance/ 目录、且该模块不导出 acceptEvidence 时，
//     五类持久落点、无须持久修订与冲突未裁定的归因与案例回查仍完成；
//   - 静态/模块契约：evidence-attribution.mjs 与 evidence-cases.mjs 源码不
//     导入也不调用 evidence-acceptance.mjs。
//
// 运行：node ./tests/test-review-attribution.mjs
// 退出码：0 = 全部场景通过；1 = 存在未通过场景，汇总中列出清单。
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { normalizeCaseId } from "../src/review/evidence-identity.mjs";
import { assert, assertEqual, repoRoot } from "./test-support.mjs";

// ---------------------------------------------------------------------------
// 契约常量（与 tests/fixtures/review-evidence/attribution-cases.json 一致）
// ---------------------------------------------------------------------------

const ATTRIBUTION_FIXTURE = path.join(
  repoRoot,
  "tests",
  "fixtures",
  "review-evidence",
  "attribution-cases.json"
);
const L1_TARGET = "docs/rules/l1/通用写作规范.md";
const ROUTE_TARGET = "docs/文章类型路由.md";
const SKILL_TARGET = ".agents/skills/wenlab-docs-audit/SKILL.md";
const L3_REGISTRATION_TARGET = ".wenlab/l3.yaml";

const L2_TARGET_BY_TYPE = Object.freeze({
  "AGENTS.md": "docs/rules/l2/AGENTSmd写作规范.md",
  README: "docs/rules/l2/READMEmd写作规范.md",
  当前状态文档: "docs/rules/l2/当前状态文档写作规范.md",
  剪藏: "docs/rules/l2/剪藏写作规范.md",
  学习笔记: "docs/rules/l2/学习笔记写作规范.md",
  "游戏攻略-游戏内容实录": "docs/rules/l2/游戏攻略-游戏内容实录写作规范.md",
  技术踩坑: "docs/rules/l2/技术踩坑写作规范.md",
  运维实践与实践记录: "docs/rules/l2/运维实践与实践记录写作规范.md",
});

// ---------------------------------------------------------------------------
// 契约参考：从案例证据生成归因决定（research.md「语义与案例草稿」的可执行形态）。
// 仅作为未来 T023/T024 的契约口径；实现契约场景负责未来实现与参考结果的一致性。
// ---------------------------------------------------------------------------

function l2Target(articleType) {
  return L2_TARGET_BY_TYPE[articleType] ?? `docs/rules/l2/${articleType}写作规范.md`;
}

function skillBehaviorText(behavior) {
  switch (behavior) {
    case "wrong-type":
      return "按正确文章类型装载并应用规范（现行按错误类型判定）";
    case "missed-load":
      return "按文章类型路由加载并应用全部应启用的 L1/L2";
    case "missed-exception":
      return "应用既有条文规定的例外，不误判该写法";
    case "evidence-unverified":
      return "对引用原文与版本做证据核验，无法核实的标注缺失";
    default:
      return "按既有条文与正确文章类型执行审阅";
  }
}

function ruledLanding(kind, mode, target, scopeOverride, articleType) {
  return {
    kind,
    mode,
    target,
    affectedTypes: [articleType],
    scopeDescription: scopeOverride ?? `修订规范条文（影响文章类型「${articleType}」的写作判定）`,
    expectedBehavior: "新增或修订条文，使该写法被规范明确允许或禁止",
    basis: [
      target,
      kind === "l1"
        ? "符合 L1 提升条件的跨类型要求"
        : kind === "l3"
          ? "项目特有要求（项目 L3 登记在案）"
          : "单一文章类型增量",
    ],
  };
}

/** 无值判断（undefined 或 null），供归因输入的缺项判断使用（eqeqeq 严格比较）。 */
function isNullish(value) {
  return value === undefined || value === null;
}

/**
 * 契约参考归因：按 FR-006~FR-008、US2 场景与 data-model.md 案例实体的状态约束
 * 从一条案例证据计算归因决定。输出所有字段均为契约口径，供未来实现对齐。
 */
function attributeCaseReference(rawEvidence) {
  const e = { ...rawEvidence };
  const missingInfo = Array.isArray(e.missingInfo) ? [...e.missingInfo] : [];
  const openReasons = [];
  const pendingAdjudication = [];
  const conflictParties =
    e.conflict && Array.isArray(e.conflict.parties) ? [...e.conflict.parties] : [];

  // 归因来源核对（FR-005/FR-007）：实际启用的 L1–L3、路由与技能登记无法核对时标记缺项。
  if (e.appliedRulesVerified === false) {
    missingInfo.push("实际启用的 L1–L3、路由与技能登记无法核对");
  }
  // 条文缺口与技能执行无法区分的判别输入（FR-007）。
  if (
    (e.rootCause === "rule-gap" || e.rootCause === "skill-execution") &&
    isNullish(e.ruleAllows)
  ) {
    missingInfo.push("无法核对当时启用条文是否已允许该写法（条文缺口与技能执行无法区分）");
  }
  if (e.rootCause === "rule-gap" && e.projectSpecific === true && isNullish(e.l3Registered)) {
    missingInfo.push("无法核对项目 L3 登记（项目特有要求的落点无法确定）");
  }
  if (e.rootCause === "l3-scope" && isNullish(e.l3Registered)) {
    missingInfo.push("无法核对项目 L3 登记与适用范围");
  }

  // 冲突裁定（FR-008）：未裁定或已裁定未落实时保持开放，不自动写规范。
  if (e.conflict) {
    if (e.conflict.adjudicated !== true) {
      openReasons.push("conflict-pending");
      pendingAdjudication.push("裁定冲突各方适用依据并记录待裁定事项");
    } else if (e.conflict.implemented !== true) {
      openReasons.push("adjudication-not-implemented");
      pendingAdjudication.push("将已裁定变更落实到共享规范/技能/路由后再核验关闭");
    }
  }
  if (missingInfo.length > 0) {
    openReasons.push("missing-evidence");
  }

  let status = "landed";
  let landing = null;

  if (openReasons.length === 0) {
    switch (e.rootCause) {
      case "rule-gap": {
        if (e.crossType === true) {
          landing = ruledLanding("l1", "content", L1_TARGET, null, e.articleType);
        } else if (e.projectSpecific === true) {
          if (e.l3Registered === false) {
            landing = ruledLanding(
              "l3",
              "scope",
              L3_REGISTRATION_TARGET,
              "项目 L3 未登记：需先登记项目特有要求或声明适用范围，不直接写正文",
              e.articleType
            );
          } else {
            landing = ruledLanding(
              "l3",
              "content",
              L3_REGISTRATION_TARGET,
              "项目 L3 登记在案，落点指向项目 L3 条文",
              e.articleType
            );
          }
        } else {
          landing = ruledLanding("l2", "content", l2Target(e.articleType), null, e.articleType);
        }
        break;
      }
      case "route-registration": {
        if (e.routeTypeCorrect === true && e.routeMissing === true) {
          landing = {
            kind: "route",
            mode: "content",
            target: ROUTE_TARGET,
            affectedTypes: [e.articleType],
            scopeDescription: `为受影响类型「${e.articleType}」加载应有的 L1/L2 规范`,
            expectedBehavior: "修订文章类型路由登记，使该类型加载本应启用的规范",
            basis: [ROUTE_TARGET, l2Target(e.articleType), L1_TARGET],
          };
        } else {
          missingInfo.push("归因输入不一致：路由登记与类型判断无法同时为真");
          openReasons.push("missing-evidence");
        }
        break;
      }
      case "skill-execution": {
        landing = {
          kind: "skill",
          mode: "content",
          target: SKILL_TARGET,
          affectedTypes: [e.articleType],
          scopeDescription: `修订审阅行为（影响文章类型「${e.articleType}」的审阅判定）`,
          expectedBehavior: `正确判定：${skillBehaviorText(e.skillBehavior)}`,
          basis: [
            "当时启用条文允许该写法（ruleAllows=true）",
            "docs/文章类型路由.md（已装载规范）",
            "wenlab-docs-audit 技能加载与证据核验步骤",
          ],
        };
        break;
      }
      case "l3-scope": {
        landing = {
          kind: "l3",
          mode: "scope",
          target: L3_REGISTRATION_TARGET,
          affectedTypes: [e.articleType],
          scopeDescription:
            e.inScope === false
              ? `对象「${e.articleType}」超出项目 L3 声明适用范围：先修正适用范围/登记，不直接写正文`
              : "核对并修正项目 L3 适用范围声明",
          expectedBehavior: "项目 L3 仅在其声明适用范围内启用",
          basis: [L3_REGISTRATION_TARGET, "docs/rules/l1/通用写作规范.md"],
        };
        break;
      }
      case "context-only": {
        status = "no-revision-needed";
        break;
      }
      default: {
        missingInfo.push(`未知根因类别：${String(e.rootCause)}`);
        openReasons.push("missing-evidence");
      }
    }
  }

  if (openReasons.length > 0) {
    status = "open";
    landing = null;
  }

  return {
    caseId: e.caseId,
    status,
    openReasons,
    landing,
    missingInfo,
    conflictParties,
    pendingAdjudication,
    priorDecisions: Array.isArray(e.pastDecisions)
      ? e.pastDecisions.map((decision) => ({ ...decision }))
      : [],
    requirementChanged: e.requirementChanged === true,
    normVersion: typeof e.normVersion === "string" ? e.normVersion : null,
    noRevisionBasis:
      e.rootCause === "context-only"
        ? ["仅当次上下文的事实更新或表达偏好，无需持久修订或回归价值"]
        : [],
  };
}

/** 决策快照：需求变更后重新归因时作为历史证据逐字保留的最小决定记录。 */
function snapshotOf(decision) {
  return {
    caseId: decision.caseId,
    status: decision.status,
    landingKind: decision.landing ? decision.landing.kind : null,
    target: decision.landing ? decision.landing.target : null,
    normVersion: decision.normVersion,
    basis: decision.landing ? [...decision.landing.basis] : [],
  };
}

// ---------------------------------------------------------------------------
// 场景运行器：逐场景记录结果，继续执行后续场景，最后汇总并设置退出码。
// ---------------------------------------------------------------------------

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

const fixture = JSON.parse(await fs.readFile(ATTRIBUTION_FIXTURE, "utf8"));

function fixtureCase(caseId) {
  const found = fixture.cases.find((item) => item.caseId === caseId);
  assert(found, `夹具缺少案例：${caseId}`);
  return found;
}

function shortLanding(decision) {
  return decision.landing
    ? `${decision.landing.kind}/${decision.landing.mode}@${decision.landing.target}`
    : "null";
}

// ---------------------------------------------------------------------------
// 场景
// ---------------------------------------------------------------------------

// -- 六类落点（SC-002 / FR-006 / FR-007）-------------------------------------

await scenario("六类落点：跨类型条文缺口→L1 提升（FR-006）", async () => {
  const decision = attributeCaseReference(fixtureCase("att-l1-gap").evidence);
  assertEqual(decision.status, "landed", "跨类型条文缺口应给出持久修订落点");
  assertEqual(decision.landing.kind, "l1", "跨类型要求应归入职责匹配的 L1");
  assertEqual(decision.landing.mode, "content", "L1 落点为正文修订");
  assertEqual(decision.landing.target, L1_TARGET, "L1 落点应指向职责匹配的 L1 规范");
  assert(decision.landing.scopeDescription.length > 0, "必须记录适用范围");
  assert(decision.landing.expectedBehavior.length > 0, "必须记录预期行为");
  assert(decision.landing.basis.length > 0, "必须记录选择依据/相关条文（FR-006）");
});

await scenario("六类落点：单一类型条文缺口→L2 类型增量（FR-006）", async () => {
  const decision = attributeCaseReference(fixtureCase("att-l2-gap").evidence);
  assertEqual(decision.status, "landed", "单一类型条文缺口应给出持久修订落点");
  assertEqual(decision.landing.kind, "l2", "单一文章类型增量应归入 L2");
  assertEqual(
    decision.landing.target,
    "docs/rules/l2/技术踩坑写作规范.md",
    "L2 落点应为对应类型规范"
  );
});

await scenario("六类落点：项目特有条文缺口→L3（FR-006）", async () => {
  const decision = attributeCaseReference(fixtureCase("att-l3-content").evidence);
  assertEqual(decision.status, "landed", "项目特有条文缺口应给出持久修订落点");
  assertEqual(decision.landing.kind, "l3", "项目特有要求应归入 L3");
  assertEqual(decision.landing.mode, "content", "已登记 L3 时落点为项目 L3 条文");
});

await scenario("六类落点：路由缺少应启规范→路由修订（FR-007 / US2 场景1）", async () => {
  const decision = attributeCaseReference(fixtureCase("att-route-missing").evidence);
  assertEqual(decision.status, "landed", "路由登记错误应给出持久修订落点");
  assertEqual(decision.landing.kind, "route", "类型正确但登记错误时应指向相应登记");
  assertEqual(decision.landing.target, ROUTE_TARGET, "路由落点应为文章类型路由");
  assert(decision.landing.affectedTypes.includes("剪藏"), "必须记录受影响类型");
  assert(/路由/.test(decision.landing.expectedBehavior), "必须指明需修订的登记");
});

await scenario("六类落点：条文允许但技能漏查例外→技能（FR-007 / US2 场景2）", async () => {
  const decision = attributeCaseReference(fixtureCase("att-skill-missed-exception").evidence);
  assertEqual(decision.status, "landed", "技能执行问题应给出持久修订落点");
  assertEqual(decision.landing.kind, "skill", "条文和登记正确但技能漏查例外时应指向技能");
  assertEqual(decision.landing.target, SKILL_TARGET, "技能落点应为审阅技能本身");
  assert(/例外/.test(decision.landing.expectedBehavior), "必须记录正确判定（应用既有例外）");
});

await scenario("六类落点：仅当次上下文→无须持久修订（FR-007 / US2 场景5）", async () => {
  const decision = attributeCaseReference(fixtureCase("att-none-context").evidence);
  assertEqual(decision.status, "no-revision-needed", "仅当次上下文应按无须持久修订结束");
  assertEqual(decision.landing, null, "无须持久修订时不产生规范/路由/技能落点");
  assert(decision.noRevisionBasis.length > 0, "必须记录无需持久修订的依据与处置");
  assertEqual(decision.caseId, "att-none-context", "案例保留，可供后续重新归因或回归");
});

// -- 六类落点全覆盖（SC-002）--------------------------------------------------

await scenario("六类落点全覆盖：夹具逐案与契约参考一致，覆盖 SC-002 六类", async () => {
  const coveredKinds = new Set();
  let noneCovered = false;
  for (const fixtureCaseItem of fixture.cases) {
    const decision = attributeCaseReference(fixtureCaseItem.evidence);
    const expected = fixtureCaseItem.expected;
    assertEqual(
      decision.status,
      expected.status,
      `案例 ${fixtureCaseItem.caseId}：契约状态与夹具预期不一致`
    );
    if (expected.landingKind) {
      assertEqual(
        decision.landing ? decision.landing.kind : null,
        expected.landingKind,
        `案例 ${fixtureCaseItem.caseId}：落点与夹具预期不一致`
      );
      assertEqual(
        decision.landing ? decision.landing.mode : null,
        expected.mode,
        `案例 ${fixtureCaseItem.caseId}：落点模式与夹具预期不一致`
      );
      coveredKinds.add(decision.landing.kind);
    } else if (expected.openReasons) {
      assertEqual(
        JSON.stringify([...decision.openReasons].sort()),
        JSON.stringify([...expected.openReasons].sort()),
        `案例 ${fixtureCaseItem.caseId}：开放原因与夹具预期不一致`
      );
      assertEqual(decision.landing, null, `案例 ${fixtureCaseItem.caseId}：开放状态不得写落点`);
    } else {
      assertEqual(
        decision.openReasons.length,
        0,
        `案例 ${fixtureCaseItem.caseId}：非开放状态不得保留待裁定原因`
      );
      if (decision.status === "no-revision-needed") {
        noneCovered = true;
      }
    }
  }
  for (const kind of ["l1", "l2", "l3", "route", "skill"]) {
    assert(coveredKinds.has(kind), `六类落点缺少 ${kind} 覆盖（SC-002）`);
  }
  assert(noneCovered, "六类落点缺少无须持久修订覆盖（SC-002）");
});

// -- L3 范围（FR-007「项目 L3 适用范围」）--------------------------------------

await scenario("L3 范围：项目特有但未登记→先登记适用范围（mode=scope）", async () => {
  const decision = attributeCaseReference(fixtureCase("att-l3-registration-missing").evidence);
  assertEqual(decision.status, "landed", "可给出 L3 范围落点");
  assertEqual(decision.landing.kind, "l3", "项目特有要求仍归入 L3 层");
  assertEqual(decision.landing.mode, "scope", "未登记时应指向适用范围/登记而非正文");
  assertEqual(decision.landing.target, L3_REGISTRATION_TARGET, "落点为项目 L3 登记文件");
  assert(/未登记/.test(decision.landing.scopeDescription), "必须说明项目 L3 未登记");
});

await scenario("L3 范围：对象超出项目 L3 声明适用范围→修正适用范围（mode=scope）", async () => {
  const decision = attributeCaseReference(fixtureCase("att-l3-scope-outside").evidence);
  assertEqual(decision.status, "landed", "可给出 L3 范围落点");
  assertEqual(decision.landing.kind, "l3", "适用范围问题落在 L3 层");
  assertEqual(decision.landing.mode, "scope", "超出声明范围时指向适用范围修正");
  assert(/超出/.test(decision.landing.scopeDescription), "必须说明对象超出声明适用范围");
});

await scenario("L3 范围与普通 L2 划界：同一写法非项目特有→L2", async () => {
  const l3 = attributeCaseReference(fixtureCase("att-l3-registration-missing").evidence);
  const l2 = attributeCaseReference(fixtureCase("att-l2-gap").evidence);
  assertEqual(l3.landing.kind, "l3", "项目特有要求归 L3");
  assertEqual(l2.landing.kind, "l2", "同一写法非项目特有应归 L2");
  assert(l3.landing.kind !== l2.landing.kind, "项目特有与共性问题必须产生不同落点");
});

// -- 条文与技能差异（FR-007 / US2 场景2）--------------------------------------

await scenario("条文与技能差异：同一写法条文缺口→L2、漏查例外→技能", async () => {
  const ruleGap = attributeCaseReference(fixtureCase("att-l2-gap").evidence);
  const skill = attributeCaseReference(fixtureCase("att-skill-missed-exception").evidence);
  assertEqual(ruleGap.landing.kind, "l2", "条文不允许该写法时写条文");
  assertEqual(skill.landing.kind, "skill", "条文允许但技能漏查例外时修订技能与审阅行为");
  assert(ruleGap.landing.kind !== skill.landing.kind, "条文缺口与技能执行必须产生不同落点");
  assert(/例外/.test(skill.landing.expectedBehavior), "技能落点必须记录正确判定（沿用例外）");
});

await scenario("条文与技能差异：判错类型/漏加载/缺证据核验均指向技能（FR-007）", async () => {
  for (const caseId of [
    "att-skill-wrong-type",
    "att-skill-missed-load",
    "att-skill-evidence-unverified",
  ]) {
    const decision = attributeCaseReference(fixtureCase(caseId).evidence);
    assertEqual(decision.status, "landed", `案例 ${caseId}：技能执行问题应给出持久修订落点`);
    assertEqual(decision.landing.kind, "skill", `案例 ${caseId}：应指向技能`);
    assertEqual(decision.landing.target, SKILL_TARGET, `案例 ${caseId}：落点应为审阅技能`);
    assert(decision.landing.expectedBehavior.length > 0, `案例 ${caseId}：必须记录正确判定`);
  }
});

// -- 缺信息（FR-005 / FR-011）-------------------------------------------------

await scenario("缺信息：实际启用规范无法核对→保持开放并标记缺项", async () => {
  const decision = attributeCaseReference(fixtureCase("att-missing-applied-rules").evidence);
  assertEqual(decision.status, "open", "归因来源无法核对时保持开放");
  assert(decision.openReasons.includes("missing-evidence"), "必须标记缺信息");
  assertEqual(decision.landing, null, "缺信息时不得自动写规范");
  assert(decision.missingInfo.length > 0, "必须列出缺失项");
  assertEqual(decision.caseId, "att-missing-applied-rules", "案例保留，未完成状态可追溯");
});

await scenario("缺信息：条文与技能判别输入缺失→保持开放", async () => {
  const decision = attributeCaseReference(fixtureCase("att-missing-rule-vs-skill").evidence);
  assertEqual(decision.status, "open", "无法区分条文缺口与技能执行时保持开放");
  assert(decision.openReasons.includes("missing-evidence"), "必须标记缺信息");
  assert(
    decision.missingInfo.some((item) => /条文/.test(item) && /技能/.test(item)),
    "缺项须指明判别输入"
  );
  assertEqual(decision.landing, null, "缺信息时不得自动写规范");
});

// -- 冲突裁定未落实（FR-008 / US2 场景4）--------------------------------------

await scenario("冲突裁定未落实：未裁定→保持待裁定，保留各方依据", async () => {
  const decision = attributeCaseReference(fixtureCase("att-conflict-pending").evidence);
  assertEqual(decision.status, "open", "规范冲突未裁定时保持开放");
  assert(decision.openReasons.includes("conflict-pending"), "必须标记待裁定");
  assertEqual(decision.landing, null, "未裁定不得自动写规范");
  assertEqual(decision.conflictParties.length, 2, "必须保留冲突各方依据");
  assert(decision.pendingAdjudication.length > 0, "必须保留待裁定事项");
});

await scenario("冲突裁定未落实：已裁定未落实→保持开放", async () => {
  const decision = attributeCaseReference(fixtureCase("att-conflict-not-implemented").evidence);
  assertEqual(decision.status, "open", "已裁定但未落实时保持开放");
  assert(decision.openReasons.includes("adjudication-not-implemented"), "必须标记未落实");
  assertEqual(decision.landing, null, "未落实不得自动写规范");
  assert(decision.pendingAdjudication.length > 0, "必须保留落实待办");
});

await scenario("冲突裁定未落实：裁定并落实后恢复常规落点", async () => {
  const decision = attributeCaseReference(fixtureCase("att-conflict-resolved").evidence);
  assertEqual(decision.openReasons.length, 0, "裁定并落实后不再保持开放");
  assertEqual(decision.status, "landed", "冲突解决后可正常落点");
  assertEqual(decision.landing.kind, "l2", "冲突解决后按条文缺口落点");
  assertEqual(decision.conflictParties.length, 2, "冲突各方依据仍随记录保留");
});

// -- 需求变更后仍可追溯先前决定（FR-004 / 数据模型「案例」）---------------------

await scenario("需求变更后仍可追溯先前决定：caseId 稳定、历史追加不覆盖", async () => {
  const trace = fixture.traceability;
  const first = attributeCaseReference(trace.first);
  assertEqual(first.status, "landed", "先前归因应按当时版本给出落点");
  assertEqual(first.landing.kind, trace.expected.firstLandingKind, "先前落点应为 L2");
  assertEqual(first.normVersion, trace.first.normVersion, "先前决定必须关联旧规范版本");

  const firstSnapshot = snapshotOf(first);
  const secondEvidence = { ...trace.second, pastDecisions: [firstSnapshot] };
  const second = attributeCaseReference(secondEvidence);
  assertEqual(second.caseId, first.caseId, "需求变更后 caseId 必须保持稳定");
  assertEqual(typeof normalizeCaseId(second.caseId), "string", "caseId 必须通过身份归一化");
  assertEqual(second.status, "landed", "重新归因后仍可给出新落点");
  assertEqual(second.landing.kind, trace.expected.secondLandingKind, "新落点应指向技能");
  assertEqual(second.normVersion, trace.second.normVersion, "新决定必须关联修订后版本");
  assertEqual(second.requirementChanged, true, "必须记录需求/规范已变更");
  assertEqual(second.priorDecisions.length, 1, "先前决定必须保留，不得被覆盖");
  assertEqual(
    JSON.stringify(second.priorDecisions[0]),
    JSON.stringify(firstSnapshot),
    "先前决定必须作为历史证据逐字保留"
  );
  assertEqual(firstSnapshot.landingKind, "l2", "历史先前的 L2 落点必须可回查");
  assertEqual(firstSnapshot.normVersion, trace.first.normVersion, "历史必须关联当时规范版本");
  assert(second.landing.kind !== firstSnapshot.landingKind, "新旧决定必须可区分");

  // FR-004：重复提交同一先前决定不得制造重复历史证据。
  const again = attributeCaseReference({ ...secondEvidence, pastDecisions: [firstSnapshot] });
  assertEqual(again.priorDecisions.length, 1, "重复提交同一先前决定不得制造重复证据");
});

// -- 契约参考完整性（FR-006 落点记录字段）--------------------------------------

await scenario("契约参考完整性：每个持久修订落点都记录选择依据/适用范围/预期行为", async () => {
  for (const fixtureCaseItem of fixture.cases) {
    const decision = attributeCaseReference(fixtureCaseItem.evidence);
    if (decision.status !== "landed" || !decision.landing) {
      continue;
    }
    const landing = decision.landing;
    assert(landing.target.length > 0, `案例 ${fixtureCaseItem.caseId}：缺少修订目标`);
    assert(landing.scopeDescription.length > 0, `案例 ${fixtureCaseItem.caseId}：缺少适用范围`);
    assert(landing.expectedBehavior.length > 0, `案例 ${fixtureCaseItem.caseId}：缺少预期行为`);
    assert(landing.basis.length > 0, `案例 ${fixtureCaseItem.caseId}：缺少相关条文/选择依据`);
    assert(shortLanding(decision).length > 0, `案例 ${fixtureCaseItem.caseId}：落点必须可定位`);
  }
});

// -- 实现契约（T023/T024 已落地，须与契约参考一致）--------------------------------

await scenario(
  "实现契约：evidence-cases.mjs 渲染的案例草稿唯一人工字段为「回归结果」（T023 落地后转绿）",
  async () => {
    const moduleUrl = pathToFileURL(
      path.join(repoRoot, "src", "review", "evidence-cases.mjs")
    ).href;
    let mod;
    try {
      mod = await import(moduleUrl);
    } catch (moduleFailure) {
      throw new Error(
        `src/review/evidence-cases.mjs 尚未可加载（T023 未落地或文件不完整）：${moduleFailure.message}`,
        { cause: moduleFailure }
      );
    }
    assert(
      typeof mod.renderCaseDraft === "function" &&
        typeof mod.checkCaseDraftHumanFields === "function" &&
        typeof mod.normalizeCaseRecord === "function",
      "证据案例模块须导出契约期望的 renderCaseDraft / checkCaseDraftHumanFields / normalizeCaseRecord"
    );
    assertEqual(
      mod.REGRESSION_RESULT_SECTION,
      "## 回归结果",
      "案例草稿唯一人工字段章节必须为「回归结果」"
    );
    assertEqual(
      mod.REGRESSION_RESULT_PLACEHOLDER,
      "/*填写通过、未通过或无法判定，说明实际观察并关联运行证据*/",
      "「回归结果」占位必须与 contracts/review-markdown.md 一致"
    );
    const representative = fixtureCase("att-none-context").evidence;
    const minimalRecord = mod.normalizeCaseRecord({
      caseId: representative.caseId,
      runId: "attribution-t022",
      historicalNorms: {
        available: true,
        articleType: representative.articleType,
        l1: ["docs/rules/l1/通用写作规范.md"],
        l2: [l2Target(representative.articleType)],
        l3: null,
      },
      impactScope: { document: "AGENTS.md", changedDocs: [] },
    });
    const draft = mod.renderCaseDraft(minimalRecord);
    assert(draft.includes("## 回归结果"), "案例草稿必须包含「## 回归结果」章节");
    const humanCheck = mod.checkCaseDraftHumanFields(draft);
    assertEqual(
      humanCheck.outsidePlaceholders.length,
      0,
      "案例草稿唯一人工字段必须为「回归结果」，其余字段不得含 /*…*/ 占位"
    );
    for (const fixtureCaseItem of fixture.cases) {
      const record = mod.normalizeCaseRecord({
        caseId: fixtureCaseItem.evidence.caseId,
        runId: "attribution-t022",
      });
      assertEqual(
        record.caseId,
        fixtureCaseItem.evidence.caseId,
        `案例 ${fixtureCaseItem.caseId} 可用最小输入建立并保持 caseId`
      );
    }
  }
);

await scenario(
  "实现契约：evidence-attribution.mjs 归因结果与契约参考一致（T024 落地后转绿）",
  async () => {
    const moduleUrl = pathToFileURL(
      path.join(repoRoot, "src", "review", "evidence-attribution.mjs")
    ).href;
    let mod;
    try {
      mod = await import(moduleUrl);
    } catch (moduleFailure) {
      throw new Error(
        `src/review/evidence-attribution.mjs 尚未实现（T024 预期）：${moduleFailure.message}`,
        { cause: moduleFailure }
      );
    }
    assert(typeof mod.attributeCase === "function", "归因模块须导出契约期望的 attributeCase");
    for (const fixtureCaseItem of fixture.cases) {
      const reference = attributeCaseReference(fixtureCaseItem.evidence);
      const actual = mod.attributeCase(fixtureCaseItem.evidence);
      assertEqual(
        actual.status,
        reference.status,
        `案例 ${fixtureCaseItem.caseId}：状态与契约参考不一致`
      );
      assertEqual(
        actual.landing ? actual.landing.kind : null,
        reference.landing ? reference.landing.kind : null,
        `案例 ${fixtureCaseItem.caseId}：落点与契约参考不一致`
      );
      assertEqual(
        JSON.stringify(actual.openReasons ?? []),
        JSON.stringify(reference.openReasons),
        `案例 ${fixtureCaseItem.caseId}：开放原因与契约参考不一致`
      );
    }
  }
);

// ---------------------------------------------------------------------------
// T013 验收（T014 前的批次目录口径）：归因与案例回查只依赖批次目录
// ---------------------------------------------------------------------------
//
// T013（specs/003-retain-case-evidence/tasks.md，Phase 4 / US2 Tests）把本文件
// 原 T026 依赖 acceptEvidence / <root>/acceptance/ 接收与例外记录的段落彻底改写
// 为基于批次目录（data-model.md「批次目录」：固定包含 work.md、trace.md、
// reconcile.json 与 cases/）的版本：
//   - 使用 evidence-store.mjs 的批次原语在仓库 .tmp/ 下创建测试批次目录，
//     写入 work.md、trace.md、reconcile.json 与 cases/<caseId>.md；
//   - 从批次目录的 cases/ 读取案例：经 evidence-cases.mjs 的批次目录收集入口
//     collectCasesUnderRoot（已支持扫描目录下 cases/）读回案例，按 caseId
//     找回并核对归因落点；
//   - 归因与案例查找完全不依赖 src/review/evidence-acceptance.mjs 的接收或
//     例外记录：完全没有 acceptance/ 目录、且 evidence-acceptance.mjs（T009
//     后仅剩说明占位、不导出任何符号）不导出 acceptEvidence 或任何接收/例外
//     入口时，五类持久落点（L1/L2/L3/route/skill）、无须持久修订与冲突未裁定
//     的归因与案例回查仍能完成；
//   - 静态/模块契约：evidence-attribution.mjs 与 evidence-cases.mjs 的源码
//     不导入也不调用 evidence-acceptance.mjs（当前断言其无引用；若未来出现
//     旧引用则本测试红灯，应列入 T014 清理）。
//
// 本段不再导入或调用 acceptEvidence，不读写 <root>/acceptance/ 接收记录，
// 也不依赖例外放行逻辑；案例读取只经 evidence-cases.mjs 的批次目录入口。

/** T013 各场景的临时批次目录登记（try/finally 统一回收，失败路径也清理）。 */
const t013BatchDirs = [];

/** T013 场景写入案例草稿使用的轮次标识。 */
const T013_RUN_ID = "attribution-t013";

/** 五类持久落点对应的修订目标（与 ATTRIBUTION_TARGETS / l2Target 一致）。 */
const T013_LANDING_TARGETS = Object.freeze({
  "att-l1-gap": { location: L1_TARGET, kind: "l1", mode: "content" },
  "att-l2-gap": { location: l2Target("技术踩坑"), kind: "l2", mode: "content" },
  "att-l3-content": { location: L3_REGISTRATION_TARGET, kind: "l3", mode: "content" },
  "att-route-missing": { location: ROUTE_TARGET, kind: "route", mode: "content" },
  "att-skill-missed-exception": { location: SKILL_TARGET, kind: "skill", mode: "content" },
});

/** 动态导入案例读写模块（evidence-cases / evidence-store）。 */
async function t013Modules() {
  const casesMod = await import(
    pathToFileURL(path.join(repoRoot, "src", "review", "evidence-cases.mjs")).href
  );
  const storeMod = await import(
    pathToFileURL(path.join(repoRoot, "src", "review", "evidence-store.mjs")).href
  );
  return { casesMod, storeMod };
}

/** 用 evidence-store.mjs 批次原语创建测试批次目录并写入固定产物。 */
async function makeT013BatchDir(storeMod) {
  const id = crypto.randomUUID().replaceAll("-", "");
  const batchDir = path.join(repoRoot, ".tmp", `review-attribution-t013-${id}`);
  await storeMod.writeBatchFile({
    batchDir,
    fileName: storeMod.BATCH_WORK_NAME,
    data: "# 审阅工作稿\n\nT013 批次的审阅工作稿（固定产物 work.md）。\n",
  });
  await storeMod.writeBatchFile({
    batchDir,
    fileName: storeMod.BATCH_TRACE_NAME,
    data: "# 留痕\n\nT013 批次留痕（固定产物 trace.md，无待填字段）。\n",
  });
  await storeMod.writeBatchFile({
    batchDir,
    fileName: storeMod.BATCH_RECONCILE_NAME,
    data: `${JSON.stringify(
      {
        runId: T013_RUN_ID,
        workDigest: "t013-work",
        commitSha: "21e4adc",
        note: "T013 对账证据：本批次案例由 cases/ 草稿提供，不读取接收记录。",
      },
      null,
      2
    )}\n`,
  });
  t013BatchDirs.push(batchDir);
  return batchDir;
}

/** 以案例身份生成最小案例记录（T023 normalizeCaseRecord 等价入口）。 */
function t013Record(casesMod, caseId) {
  return casesMod.normalizeCaseRecord({ caseId, runId: T013_RUN_ID });
}

/** 按案例身份把一份案例草稿写入 <batchDir>/cases/<caseId>.md。 */
async function writeT013CaseDraft({ storeMod, casesMod, batchDir, caseId }) {
  const draft = casesMod.renderCaseDraft(t013Record(casesMod, caseId));
  await storeMod.writeBatchCaseFile({ batchDir, caseName: `${caseId}.md`, data: draft });
}

/** 断言批次目录固定包含 work.md、trace.md、reconcile.json 与 cases/，且无 acceptance/。 */
async function assertT013BatchLayout(batchDir) {
  const rootEntries = await fs.readdir(batchDir);
  for (const fixedName of ["work.md", "trace.md", "reconcile.json"]) {
    assert(rootEntries.includes(fixedName), `批次目录必须固定包含 ${fixedName}`);
  }
  assert(rootEntries.includes("cases"), "批次目录必须固定包含 cases/");
  assert(!rootEntries.includes("acceptance"), "批次目录不得包含 acceptance/ 接收目录");
}

/** 断言批次目录确实没有 acceptance/ 目录（访问应报 ENOENT）。 */
async function assertT013NoAcceptanceDir(batchDir) {
  try {
    await fs.access(path.join(batchDir, "acceptance"));
  } catch (failure) {
    if (failure && failure.code === "ENOENT") {
      return;
    }
    throw failure;
  }
  assert(false, `批次目录不应存在 acceptance/ 目录：${batchDir}`);
}

// -- 批次目录 cases/ 读取与归因（SC-002，T013 验收）------------------------------

try {
  await scenario(
    "T013 验收：从批次目录 cases/ 读取案例——五类持久落点逐一批次回查并归因",
    async () => {
      const { casesMod, storeMod } = await t013Modules();
      const attributionMod = await import(
        pathToFileURL(path.join(repoRoot, "src", "review", "evidence-attribution.mjs")).href
      );
      for (const [caseId, spec] of Object.entries(T013_LANDING_TARGETS)) {
        const batchDir = await makeT013BatchDir(storeMod);
        await writeT013CaseDraft({ storeMod, casesMod, batchDir, caseId });
        await assertT013BatchLayout(batchDir);

        // 归因：attributeCase 对五类持久落点分别给出可核对落点（SC-002）。
        const decision = attributionMod.attributeCase(fixtureCase(caseId).evidence);
        assertEqual(decision.status, "landed", `案例 ${caseId}：应有持久修订落点`);
        assertEqual(decision.landing.kind, spec.kind, `案例 ${caseId}：落点类型不符合归因契约`);
        assertEqual(decision.landing.mode, spec.mode, `案例 ${caseId}：落点模式不符合归因契约`);
        assertEqual(
          decision.landing.target,
          spec.location,
          `案例 ${caseId}：落点目标不符合归因契约`
        );

        // 案例读取只来自批次目录 cases/（collectCasesUnderRoot 扫描目录下 cases/）。
        const records = await casesMod.collectCasesUnderRoot(batchDir);
        const hits = casesMod.findCases(records, { caseId });
        assert(
          hits.some(
            (hit) => hit.record.caseId === caseId && (hit.matchedBy ?? []).includes("caseId")
          ),
          `案例 ${caseId}：应从批次目录 cases/ 按 caseId 找回`
        );
        const record = hits.find((hit) => hit.record.caseId === caseId).record;
        assertEqual(record.source.kind, "draft", `案例 ${caseId}：应从 cases/ 草稿建立记录`);
        assertEqual(
          record.source.caseDraftPath,
          `cases/${caseId}.md`,
          `案例 ${caseId}：案例草稿来源应指向批次目录 cases/`
        );
      }
    }
  );

  await scenario(
    "T013 验收：无须持久修订与冲突未裁定——从批次目录 cases/ 读取并完成归因与回查",
    async () => {
      const { casesMod, storeMod } = await t013Modules();
      const attributionMod = await import(
        pathToFileURL(path.join(repoRoot, "src", "review", "evidence-attribution.mjs")).href
      );
      const batchDir = await makeT013BatchDir(storeMod);
      await writeT013CaseDraft({ storeMod, casesMod, batchDir, caseId: "att-none-context" });
      await writeT013CaseDraft({ storeMod, casesMod, batchDir, caseId: "att-conflict-pending" });
      await writeT013CaseDraft({ storeMod, casesMod, batchDir, caseId: "att-l2-gap" });
      await assertT013BatchLayout(batchDir);
      const records = await casesMod.collectCasesUnderRoot(batchDir);

      // 无须持久修订（FR-029 / US2 场景 5）。
      const noneDecision = attributionMod.attributeCase(fixtureCase("att-none-context").evidence);
      assertEqual(
        noneDecision.status,
        "no-revision-needed",
        "仅当次上下文应按无须持久修订结束（FR-029）"
      );
      assertEqual(noneDecision.landing, null, "无须持久修订不产生规范/路由/技能落点");
      assert(noneDecision.noRevisionBasis.length > 0, "必须记录无需持久修订的依据与处置");
      assert(
        casesMod
          .findCases(records, { caseId: "att-none-context" })
          .some((hit) => hit.record.caseId === "att-none-context"),
        "无须持久修订的案例仍可从批次目录 cases/ 按 caseId 找回（FR-012）"
      );

      // 冲突未裁定（FR-008 / US2 场景 4）。
      const conflictDecision = attributionMod.attributeCase(
        fixtureCase("att-conflict-pending").evidence
      );
      assertEqual(conflictDecision.status, "open", "冲突未裁定案例必须保持开放（FR-008）");
      assert(conflictDecision.openReasons.includes("conflict-pending"), "必须标记待裁定");
      assertEqual(conflictDecision.landing, null, "未裁定不得自动写规范");
      assertEqual(conflictDecision.conflictParties.length, 2, "必须保留冲突各方依据");
      assert(
        casesMod
          .findCases(records, { caseId: "att-conflict-pending" })
          .some((hit) => hit.record.caseId === "att-conflict-pending"),
        "冲突未裁定案例仍可从批次目录 cases/ 按 caseId 找回"
      );
    }
  );

  await scenario(
    "T013 验收：无 acceptance/ 且 evidence-acceptance.mjs 无导出时，归因与案例回查仍完成",
    async () => {
      const { casesMod, storeMod } = await t013Modules();
      const attributionMod = await import(
        pathToFileURL(path.join(repoRoot, "src", "review", "evidence-attribution.mjs")).href
      );

      // evidence-acceptance.mjs（T009 后仅剩说明占位）不导出 acceptEvidence 或
      // 任何接收/例外入口。
      const acceptanceModule = await import(
        pathToFileURL(path.join(repoRoot, "src", "review", "evidence-acceptance.mjs")).href
      );
      assertEqual(
        Object.keys(acceptanceModule).length,
        0,
        "evidence-acceptance.mjs 不应导出任何符号（acceptEvidence 等接收/例外入口均已移除）"
      );
      assertEqual(
        typeof acceptanceModule.acceptEvidence,
        "undefined",
        "evidence-acceptance.mjs 不应导出 acceptEvidence"
      );

      // 静态/模块契约：evidence-attribution.mjs 与 evidence-cases.mjs 的源码不
      // 导入也不调用 evidence-acceptance.mjs（出现旧引用即红灯，应列入 T014 清理）。
      for (const [label, filePath] of [
        [
          "evidence-attribution.mjs",
          path.join(repoRoot, "src", "review", "evidence-attribution.mjs"),
        ],
        ["evidence-cases.mjs", path.join(repoRoot, "src", "review", "evidence-cases.mjs")],
      ]) {
        const source = await fs.readFile(filePath, "utf8");
        assert(
          !source.includes("evidence-acceptance"),
          `${label} 源码不应导入或调用 evidence-acceptance.mjs`
        );
        assert(!source.includes("acceptEvidence"), `${label} 源码不应调用 acceptEvidence`);
      }

      // 完全无 acceptance/ 目录的条件下，建立批次目录并完成五类持久落点、无须
      // 持久修订与冲突未裁定的归因与案例回查。
      const batchDir = await makeT013BatchDir(storeMod);
      for (const [caseId] of Object.entries(T013_LANDING_TARGETS)) {
        await writeT013CaseDraft({ storeMod, casesMod, batchDir, caseId });
      }
      await writeT013CaseDraft({ storeMod, casesMod, batchDir, caseId: "att-none-context" });
      await writeT013CaseDraft({ storeMod, casesMod, batchDir, caseId: "att-conflict-pending" });
      await assertT013BatchLayout(batchDir);
      await assertT013NoAcceptanceDir(batchDir);
      const records = await casesMod.collectCasesUnderRoot(batchDir);

      for (const [caseId, spec] of Object.entries(T013_LANDING_TARGETS)) {
        const decision = attributionMod.attributeCase(fixtureCase(caseId).evidence);
        assertEqual(
          decision.status,
          "landed",
          `案例 ${caseId}：无 acceptance/ 时仍应有持久修订落点`
        );
        assertEqual(decision.landing.kind, spec.kind, `案例 ${caseId}：落点类型须与归因契约一致`);
        assertEqual(
          decision.landing.target,
          spec.location,
          `案例 ${caseId}：落点目标须与归因契约一致`
        );
        assert(
          casesMod
            .findCases(records, { caseId })
            .some(
              (hit) => hit.record.caseId === caseId && (hit.matchedBy ?? []).includes("caseId")
            ),
          `案例 ${caseId}：无 acceptance/ 时仍应从批次目录 cases/ 找回案例`
        );
      }
      const noneDecision = attributionMod.attributeCase(fixtureCase("att-none-context").evidence);
      assertEqual(
        noneDecision.status,
        "no-revision-needed",
        "无 acceptance/ 时无须持久修订结论应保持"
      );
      assert(
        casesMod
          .findCases(records, { caseId: "att-none-context" })
          .some((hit) => hit.record.caseId === "att-none-context"),
        "无 acceptance/ 时无须持久修订案例仍可回查"
      );
      const conflictDecision = attributionMod.attributeCase(
        fixtureCase("att-conflict-pending").evidence
      );
      assertEqual(conflictDecision.status, "open", "无 acceptance/ 时冲突未裁定应保持开放");
      assert(
        conflictDecision.openReasons.includes("conflict-pending"),
        "无 acceptance/ 时待裁定原因应保留"
      );
      assert(
        casesMod
          .findCases(records, { caseId: "att-conflict-pending" })
          .some((hit) => hit.record.caseId === "att-conflict-pending"),
        "无 acceptance/ 时冲突未裁定案例仍可回查"
      );
    }
  );
} finally {
  // T013 场景统一回收临时批次目录（无论通过或失败都在 finally 中清理）。
  for (const batchDir of t013BatchDirs) {
    await fs.rm(batchDir, { recursive: true, force: true }).catch((error) => {
      console.log(`  cleanup failed for ${batchDir}: ${error.message}`);
    });
  }
}

// ---------------------------------------------------------------------------
// 汇总与退出码
// ---------------------------------------------------------------------------

const passed = results.filter((result) => result.status === "PASS").length;
const failed = results.filter((result) => result.status === "FAIL");
console.log(`\n契约测试汇总：PASS ${passed}，FAIL ${failed.length}`);
if (failed.length > 0) {
  console.log("以下场景未通过：");
  for (const failure of failed) {
    console.log(`  - ${failure.name}`);
  }
  process.exitCode = 1;
} else {
  console.log("全部契约场景通过。");
  process.exitCode = 0;
}
