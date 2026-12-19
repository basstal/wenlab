// src/review/evidence-acceptance.mjs — 废弃占位（specs/003-retain-case-evidence，T009）。
//
// 命令面已按契约移除 `accept` 命令，不再读取例外批准、逾期与补核：
//   - contracts/review-evidence-cli.md「命令面不提供 accept，也不读取例外批准、
//     责任人或期限」；
//   - T009 从本模块与 src/review-evidence.mjs 移除了 acceptEvidence、
//     formatAcceptanceResult、例外批准（exception / validateExceptionRecord /
//     exceptionApplicability）、逾期（overdue）与补核（reVerification /
//     exceptionFulfillmentFromRecords）的全部实现。
//
// 本文件保留为无副作用的说明占位，避免批次契约路径缺失的误解；不再被
// src/review-evidence.mjs 导入。对接收记录的残余调用由后续任务移除：
// tests/test-review-attribution.mjs 在 T013 改写，evidence-attribution.mjs /
// evidence-cases.mjs 在 T014 去掉对本模块的调用，回归接入在 T016 只读
// reconcile.json。确认无任何引用后可以整体删除本文件。
//
// 本模块不导出任何符号。
