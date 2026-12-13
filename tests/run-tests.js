const assert = require('assert');
const fs = require('fs');
const path = require('path');
const parser = require('../cloudfunctions/common/parser');
const pdfRenderer = require('../cloudfunctions/common/pdf-renderer');
const workbookParser = require('../cloudfunctions/seedWorkbookData/workbook-parser');
const XLSX = require('../cloudfunctions/seedWorkbookData/node_modules/xlsx');
const membershipImporter = require('../scripts/import-membership');
const pathwayImporter = require('../scripts/import-pathways');
const agendaUtil = require('../miniprogram/utils/agenda');
const agendaQuery = require('../cloudfunctions/agendaQuery');
const common = require('../cloudfunctions/common');
const lookupOptions = require('../cloudfunctions/lookupOptions');
const adminPathways = require('../cloudfunctions/adminPathways');
const saveAgenda = require('../cloudfunctions/saveAgenda');
const signupModel = require('../cloudfunctions/common/signup');
const signupService = require('../cloudfunctions/signupService');
const exportAgendaPdf = require('../cloudfunctions/exportAgendaPdf');
const adminMemberships = require('../cloudfunctions/adminMemberships');
const membershipCommon = require('../cloudfunctions/adminMemberships/node_modules/agenda-common');
const membershipRoleMigration = require('../scripts/migrate-membership-roles');
const memberSearch = require('../miniprogram/utils/member-search');
const pathwaySearch = require('../miniprogram/utils/pathway-search');
const memberFilter = require('../miniprogram/utils/member-filter');
const signupView = require('../miniprogram/utils/signup-view');
const pdfPreview = require('../miniprogram/utils/pdf-preview');
const membershipInvites = require('../cloudfunctions/membershipInvites');
const singletonAgendaMigration = require('../scripts/migrate-singleton-agenda');
const isolatedMigration = require('../scripts/migrate-isolated-data');
const clubIdMigration = require('../scripts/migrate-club-id');
const cloudFunctionEnvironment = require('../scripts/configure-cloudfunction-env');
const embeddedSignupMigration = require('../scripts/migrate-embedded-signups');
const pdfFunctionConfig = require('../scripts/configure-pdf-function');
const workbookSeed = require('../cloudfunctions/seedWorkbookData');
const { PDFDocument } = require('../cloudfunctions/common/node_modules/pdf-lib');

let memberships = [];
let pathways = [];

const SAMPLE_TEXT = `#接龙
示例俱乐部第760期中文会议，欢迎大家报名角色

📆时间：2026年7月8日周三19:30-21:30
🏠地址：会议地点由俱乐部模板配置

礼宾官（宾客） ：匿名来宾
会议经理：示例甲
总主持人：示例乙
时间官：示例丙
语法师：[太阳]
总体点评：示例丁

即兴主持人：示例戊
即兴点评：示例己

备稿演讲者1：示例庚
项目级别：L4P3
点评者1：示例甲

备稿演讲者2：示例戊
项目级别：L2P2
点评者2：示例乙

参与者请接龙报名：
1. 示例戊
2. Member.A
3. External.Member(Other Club)`;

/**
 * 方法是什么：断言姓名可以匹配到指定会员中文名。
 * 方法作用：复用姓名匹配逻辑验证简称、混合名和括号说明。
 * 为什么添加：姓名匹配是接龙解析质量的关键，测试可以防止后续改动破坏匹配。
 */
function assertMember(rawName, expectedNameZh) {
  const match = parser.matchMemberByName(rawName, memberships);
  assert.strictEqual(match.matched, true, `${rawName} 应该匹配成功`);
  assert.strictEqual(match.member.nameZh, expectedNameZh, `${rawName} 应匹配 ${expectedNameZh}`);
}

/**
 * 方法是什么：构造最小 Excel 导入样例。
 * 方法作用：在不读取代码内置数据的情况下，生成包含会员和路径工作表的测试工作簿。
 * 为什么添加：本地测试应验证真实 Excel 解析链路，而不是继续依赖静态 JSON fixture。
 */
function createWorkbookFixture() {
  const workbook = XLSX.utils.book_new();
  const membershipRows = [
    ['昵称', '姓名', '英文名', '加入头马时间', 'Title on Agenda', '议程表填写', '路径', '路径(中文)'],
    ['', '示例甲', 'Member A', '2010-11-01', 'Member A(PM)', '示例甲(PM)', 'Presentation Mastery', '精通演讲'],
    ['', '示例乙', 'Member B', '', 'Member B(PM)', '示例乙(PM)', '', ''],
    ['', '示例丙', 'Member C', '', 'Member C(MS)', '示例丙(MS)', '', ''],
    ['', '示例丁', 'Member D', '', 'Member D(IP1)', '示例丁(IP1)', '', ''],
    ['', '示例戊', 'Member E', '', 'Member E(IP1)', '示例戊(IP1)', '', ''],
    ['', '示例庚', 'Member F', '', 'Member F(PM)', '示例庚(PM)', '', ''],
    ['', '历史会员', '', '', '', '', '', ''],
    ['', '历史姓名', 'History Name', '', 'History Name(PM)', '历史姓名(PM)', '', '']
  ];
  const pathwayRows = [
    ['', 'Project', 'Objective', '', '项目名称', '项目目标', ''],
    ['Level 2', '', '', '', '', '', ''],
    ['L2P2', 'Effective Body Language', 'Objective', 'L2P2 Effective Body Language', '有效的肢体语言', '目标', 'L2P2 有效的肢体语言'],
    ['Level 4', '', '', '', '', '', ''],
    ['L4P3', 'Project Four', 'Objective Four', 'L4P3 Project Four', '项目四', '目标四', 'L4P3 项目四']
  ];
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(membershipRows), 'Membership');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(pathwayRows), 'Pathways(新)');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

/**
 * 方法是什么：测试 Excel 工作簿解析。
 * 方法作用：确认 Membership 和 Pathways 数据直接从工作簿转换为数据库记录。
 * 为什么添加：基础数据缺失或误读工作表会导致接龙解析和 PDF 项目描述无法正常工作。
 */
function testWorkbookData() {
  const result = workbookParser.parseWorkbook(createWorkbookFixture());
  memberships = result.memberships;
  pathways = result.pathways;
  assert.strictEqual(result.sheets.memberships, 'Membership');
  assert.strictEqual(result.sheets.pathways, 'Pathways(新)');
  assert.strictEqual(memberships.length, 7, 'Membership Excel 数据数量异常');
  assert.strictEqual(pathways.length, 2, 'Pathways Excel 数据数量异常');
  assert.strictEqual(memberships[0].joinedAt, '2010-11-01', 'Excel 日期转换异常');
  assert.strictEqual(memberships[6].status, 'history', '历史会员区域识别异常');
  assert.ok(memberships.some(function findMo(member) {
    return member.nameZh === '示例庚';
  }), '应包含示例庚');
  assert.ok(pathways.some(function findL2P2(item) {
    return item.code === 'L2P2';
  }), '应包含 L2P2 项目');
  const prepared = membershipImporter.prepareMembers(Array.from({ length: 30 }, function createMember(_, index) {
    return result.memberships[index % result.memberships.length];
  }));
  assert.strictEqual(prepared.length, 26, 'Membership 精简数量异常');
  assert.ok(!Object.prototype.hasOwnProperty.call(prepared[0], 'sourceKey'), '不应保存 sourceKey');
  assert.ok(!Object.prototype.hasOwnProperty.call(prepared[0], 'rawRow'), '不应保存 rawRow');
  assert.ok(!Object.prototype.hasOwnProperty.call(prepared[0], 'titleOnAgenda'), '不应保存 titleOnAgenda');
  const pathway = pathwayImporter.preparePathway(pathways[0]);
  assert.deepStrictEqual(Object.keys(pathway).sort(), ['code', 'fullLabelEn', 'fullLabelZh', 'level', 'objectiveEn', 'objectiveZh', 'searchText'].sort(), 'Pathways 字段白名单异常');
  const seededMember = workbookSeed.sanitizeMembership(Object.assign({}, memberships[0], { rawRow: ['private'], sourceKey: 'source-key' }));
  assert.strictEqual(Object.prototype.hasOwnProperty.call(seededMember, 'rawRow'), false, '云端导入不应保存 rawRow');
  assert.strictEqual(Object.prototype.hasOwnProperty.call(seededMember, 'sourceKey'), false, '云端导入不应保存 sourceKey');
  assert.strictEqual(seededMember.clubId, 1);
  const seededPathway = workbookSeed.sanitizePathway(Object.assign({}, pathways[0], { rawRow: ['private'], sourceKey: 'source-key' }));
  assert.strictEqual(Object.prototype.hasOwnProperty.call(seededPathway, 'rawRow'), false, '云端路径导入不应保存 rawRow');
}

/**
 * 方法是什么：测试姓名匹配能力。
 * 方法作用：覆盖中文简称、英文加中文姓、括号俱乐部说明等常见接龙写法。
 * 为什么添加：接龙里姓名写法非常自由，需要确保关键样例能匹配 Membership。
 */
function testNameMatching() {
  assertMember('示例乙', '示例乙');
  assertMember('示例丙', '示例丙');
  assertMember('示例丁', '示例丁');
  assertMember('Member E', '示例戊');
  assert.strictEqual(parser.matchMemberByName('External.Member(Other Club)', memberships).matched, false, '外部人员应保留待确认');
}

/**
 * 方法是什么：测试规则解析议程。
 * 方法作用：用第 760 期样例接龙验证会议字段、角色、备稿和参与者。
 * 为什么添加：保留纯函数测试覆盖解析结果到议程结构的转换。
 */
function testRuleParser() {
  const agenda = parser.validateAgenda(parser.parseAgendaByRules(SAMPLE_TEXT, memberships, pathways));
  assert.strictEqual(agenda.meetingInfo.meetingNo, '760');
  assert.strictEqual(agenda.meetingInfo.language, 'zh');
  assert.strictEqual(agenda.meetingInfo.date, '2026-07-08');
  assert.strictEqual(agenda.roles.meetingManager.rawName, '示例甲');
  assert.strictEqual(agenda.roles.grammarian.rawName, '');
  assert.strictEqual(agenda.preparedSpeeches.length, 2);
  assert.ok(agenda.items.length >= 10, '应生成基础流程项目');
  assert.strictEqual(agenda.participants.length, 3);
  return agenda;
}

/**
 * 方法是什么：测试模块化议程时间和排序。
 * 方法作用：验证模块、流程行、限时累计和同模块移动逻辑。
 * 为什么添加：编辑器的核心行为不能只依赖微信开发者工具手工验证。
 */
function testAgendaModel() {
  const template = agendaUtil.createDefaultTemplate();
  const agenda = agendaUtil.createAgendaFromFacts({
    meetingInfo: { startTime: '19:30', endTime: '21:30' },
    preparedSpeeches: [{ id: 'one', duration: 6 }, { id: 'two', duration: 7 }]
  }, template);
  const timeMap = Object.fromEntries(agenda.sections.map(function mapSection(section) {
    return [section.id, [section.startTime, section.duration]];
  }));
  assert.strictEqual(agenda.schemaVersion, 2, '应升级为 AgendaV2');
  assert.deepStrictEqual(agenda.bestAwards, { preparedSpeech: '', tableTopics: '', role: '', evaluator: '' });
  assert.deepStrictEqual(timeMap.venueIntroduction, ['19:30', 2]);
  assert.deepStrictEqual(timeMap.opening, ['19:32', 5]);
  assert.deepStrictEqual(timeMap.facilitatorIntroduction, ['19:37', 11]);
  assert.deepStrictEqual(timeMap.tableTopics, ['19:48', 25]);
  assert.deepStrictEqual(timeMap.preparedSpeech, ['20:13', 14]);
  assert.deepStrictEqual(timeMap.break, ['20:27', 5]);
  assert.strictEqual(timeMap.specialSession, undefined);
  assert.deepStrictEqual(timeMap.evaluation, ['20:32', 7]);
  assert.deepStrictEqual(timeMap.facilitatorReport, ['20:39', 17]);
  assert.deepStrictEqual(timeMap.vote, ['20:56', 1]);
  assert.deepStrictEqual(timeMap.closing, ['20:57', 7]);
  assert.deepStrictEqual(timeMap.end, ['21:04', 0]);
  assert.strictEqual(agenda.computedEndTime, '21:04');
  assert.strictEqual(agenda.timeMismatch, true);
}

/**
 * 方法是什么：测试 Pathways 时长和点评派生。
 * 方法作用：验证区间上限、缺省七分钟以及备稿排序删除后的点评同步。
 * 为什么添加：备稿块是新编辑器中数据联动和时间计算最复杂的部分。
 */
function testPreparedSpeechRules() {
  assert.strictEqual(agendaUtil.parsePathwayDuration('建议演讲 4-6分钟', 7), 6);
  assert.strictEqual(agendaUtil.parsePathwayDuration('演讲时间 5至7 分钟', 7), 7);
  assert.strictEqual(agendaUtil.parsePathwayDuration('没有时间', 7), 7);
  const template = agendaUtil.createDefaultTemplate();
  const agenda = agendaUtil.createAgendaFromFacts({
    preparedSpeeches: [
      { id: 'one', titleZh: '第一篇', duration: 6, speaker: { rawName: '甲' }, evaluator: { rawName: '点评甲' } },
      { id: 'two', titleZh: '第二篇', duration: 7, speaker: { rawName: '乙' }, evaluator: { rawName: '点评乙' } }
    ]
  }, template);
  const prepared = agenda.sections.find(function findPrepared(section) { return section.id === 'preparedSpeech'; });
  const evaluation = agenda.sections.find(function findEvaluation(section) { return section.id === 'evaluation'; });
  assert.strictEqual(evaluation.children.length, 2);
  assert.strictEqual(evaluation.children[1].person.rawName, '点评乙');
  prepared.children.splice(0, 1);
  agendaUtil.calculateAgenda(agenda, template);
  assert.strictEqual(evaluation.children.length, 1);
  assert.strictEqual(evaluation.children[0].person.rawName, '点评乙');
}

/**
 * 方法是什么：测试 Pathways 编辑和搜索规则。
 * 方法作用：确认项目要求不截断、隐藏等级仍能保存等级，以及中英文项目字段都可搜索。
 * 为什么添加：Pathways 管理和备稿项目选择共享同一组基础字段，任一环节截断都会影响议程内容。
 */
function testPathwayEditingAndSearch() {
  const longObjective = '项目要求'.repeat(80);
  const payload = adminPathways.buildPathwayPayload({
    code: 'L3P2',
    fullLabelZh: '有效沟通',
    fullLabelEn: 'Effective Communication',
    objectiveZh: longObjective,
    objectiveEn: 'Deliver an effective communication speech.'
  });
  assert.strictEqual(payload.objectiveZh, longObjective);
  assert.strictEqual(payload.level, 'Level 3');
  assert.ok(payload.searchText.includes(longObjective));
  assert.strictEqual(adminPathways.levelFromCode('L4P1'), 'Level 4');
  assert.strictEqual(adminPathways.levelFromCode('OTHER'), '');

  const options = [
    { code: 'L1P1', level: 'Level 1', fullLabelZh: '了解你的沟通风格', fullLabelEn: 'Know Your Communication Style' },
    { code: 'L2P3', level: 'Level 2', fullLabelZh: '有效沟通', fullLabelEn: 'Effective Communication' },
    { code: 'OTHER', fullLabelZh: '其他', fullLabelEn: 'Other', isOther: true }
  ];
  assert.deepStrictEqual(pathwaySearch.filterPathways(options, 'level 2').map((item) => item.code), ['L2P3']);
  assert.deepStrictEqual(pathwaySearch.filterPathways(options, '沟通风格').map((item) => item.code), ['L1P1']);
  assert.deepStrictEqual(pathwaySearch.filterPathways(options, 'EFFECTIVE').map((item) => item.code), ['L2P3']);
  assert.strictEqual(pathwaySearch.pathwayKey(options[2]), 'OTHER');
  const editMarkup = fs.readFileSync(path.join(__dirname, '../miniprogram/pages/pathways/edit/edit.wxml'), 'utf8');
  assert.strictEqual(editMarkup.includes('等级'), false);
  assert.ok(editMarkup.includes('maxlength="-1"'));
}

/**
 * 方法是什么：测试空人员和模板会长默认值。
 * 方法作用：确认新建议程清空待填写角色，同时按模板干事信息填入会长并支持中英文姓名。
 * 为什么添加：默认人员值会同时影响编辑页校验、报名槽位和 PDF 导出显示。
 */
function testAgendaPersonDefaultsAndOfficerSync() {
  const template = agendaUtil.createDefaultTemplate();
  template.locales.zh.page2.officers[0] = { role: '会长 President', name: '示例会长 Example President', phone: '00000000000', wechat: 'example-president' };
  const chineseAgenda = agendaUtil.createAgendaFromFacts({}, template);
  const signIn = chineseAgenda.sections.find((section) => section.id === 'signIn').row;
  assert.ok(signIn.persons.every((person) => !person.rawName && !person.clubZh && !person.clubEn));
  const chineseOpening = chineseAgenda.sections.find((section) => section.id === 'opening').children.find((row) => row.id === 'openingRemarks');
  assert.strictEqual(chineseOpening.person.displayNameZh, '示例会长');

  const englishAgenda = agendaUtil.createAgendaFromFacts({ meetingInfo: { language: 'en' } }, template);
  const englishOpening = englishAgenda.sections.find((section) => section.id === 'opening').children.find((row) => row.id === 'openingRemarks');
  assert.strictEqual(englishOpening.person.displayNameEn, 'Example President');

  const normalizedTemplate = agendaUtil.normalizeTemplate({
    locales: { zh: { page2: { officers: [{ role: '会长 President', name: '匿名负责人', phone: '00000000000', wechat: 'anonymous-contact' }] } } }
  });
  assert.strictEqual(normalizedTemplate.page2.officers[0].phone, '00000000000');
  assert.strictEqual(normalizedTemplate.locales.en.page2.officers[0].wechat, 'anonymous-contact');
  assert.strictEqual(normalizedTemplate.locales.en.page2.officers[0].name, '匿名负责人');
}

function testSignupRoleSlots() {
  let agenda = agendaUtil.createAgendaFromFacts({
    rolePeople: { toastmaster: { rawName: '预设主持人' } },
    preparedSpeeches: [{ id: 'speech-one' }, { id: 'speech-two' }]
  }, agendaUtil.createDefaultTemplate());
  agenda = agendaUtil.addDynamicModule(agenda, 'icebreaker');
  agenda = agendaUtil.addDynamicModule(agenda, 'workshop');
  const slots = signupModel.buildRoleSlots(agenda);
  assert.strictEqual(slots.length, 17, '应生成11个固定角色、4个备稿槽位和2个动态角色');
  assert.strictEqual(slots.find((slot) => slot.id === 'role:toastmaster').preset, true);
  assert.strictEqual(slots.find((slot) => slot.id === 'role:nextMeetingHost').label, '会议角色预定');
  const mergedLegacySlots = signupModel.mergeSlots(slots.filter((slot) => slot.id !== 'role:nextMeetingHost'), agenda);
  assert.ok(mergedLegacySlots.some((slot) => slot.id === 'role:nextMeetingHost'), '旧报名快照应自动补齐角色预定槽位');
  const legacyRoleBooking = agenda.sections.find((section) => section.id === 'closing').children.find((row) => row.id === 'roleBooking');
  legacyRoleBooking.roleKey = '';
  const upgradedAgenda = agendaUtil.normalizeAgenda(agenda, agendaUtil.createDefaultTemplate());
  const upgradedRoleBooking = upgradedAgenda.sections.find((section) => section.id === 'closing').children.find((row) => row.id === 'roleBooking');
  assert.strictEqual(upgradedRoleBooking.roleKey, 'nextMeetingHost', '旧会议应自动补齐角色预定槽位标识');
  assert.ok(slots.some((slot) => slot.id === 'prepared:speech-two:evaluator'));
  assert.ok(slots.some((slot) => slot.roleKey === 'icebreaker'));
  assert.ok(slots.some((slot) => slot.roleKey === 'workshop'));
  agenda.sections.find((section) => section.id === 'tableTopics').enabled = false;
  const disabledSlots = signupModel.buildRoleSlots(agenda);
  assert.strictEqual(disabledSlots.some((slot) => slot.id === 'role:tableTopicsMaster'), false, '禁用即兴演讲后不应生成主持人槽位');
  assert.strictEqual(disabledSlots.some((slot) => slot.id === 'role:tableTopicsEvaluator'), false, '禁用即兴演讲后不应生成点评人槽位');
  assert.deepStrictEqual(signupModel.allowedPersonTypes('guestReception'), ['member', 'club', 'guest']);
  assert.deepStrictEqual(signupModel.allowedPersonTypes('ahCounter'), ['member', 'club', 'guest']);
  assert.deepStrictEqual(signupModel.allowedPersonTypes('photographer'), ['member', 'club', 'guest']);
  assert.strictEqual(signupModel.canSignupAs('timer', 'guest'), false);
  assert.strictEqual(signupModel.canSignupAs('timer', 'club'), true);
  assert.notStrictEqual(
    signupModel.signupPersonKey({ openid: 'same-user', memberId: 'member-a' }),
    signupModel.signupPersonKey({ openid: 'same-user', memberId: 'member-b' }),
    '同一微信代报不同会员时应显示为两个人'
  );
  assert.strictEqual(
    signupModel.signupPersonKey({ openid: 'same-user', memberId: 'member-a', slotId: 'role:timer' }),
    signupModel.signupPersonKey({ openid: 'same-user', memberId: 'member-a', slotId: 'role:grammarian' }),
    '同一会员报名多个角色时应合并显示'
  );
  const timer = slots.find((slot) => slot.id === 'role:timer');
  const updated = signupModel.writeSlotPerson(agenda, timer, { name: '时间官甲', personType: 'guest', club: '宾客' });
  const timerRows = [];
  updated.sections.forEach((section) => (section.children || []).forEach((row) => { if (row.roleKey === 'timer') timerRows.push(row); }));
  assert.strictEqual(timerRows.length, 2, '时间官介绍与报告应共享角色');
  assert.ok(timerRows.every((row) => row.person.rawName === '时间官甲'));
  assert.strictEqual(signupModel.displayRoleLabel('guestReception', '宾客 SAA', 'en'), 'SAA（Guest）');
  assert.strictEqual(signupModel.displayRoleLabel('memberReception', '会员 SAA', 'en'), 'SAA（Member）');
  assert.strictEqual(signupModel.displayRoleLabel('toastmaster', '总主持人', 'en'), 'TOM');
  assert.strictEqual(signupModel.displayRoleLabel('preparedEvaluator', '备稿点评师 1', 'en'), 'IE');
  assert.strictEqual(signupModel.displayRoleLabel('workshop', '工作坊主持人', 'en'), 'Workshop Facilitator');
  assert.strictEqual(signupModel.displayRoleLabel('timer', '时间官', 'zh'), '时间官');
}

function testSignupProfiles() {
  const member = { _id: 'member-1', nameZh: '会员甲', nameEn: 'Member A', educationAwards: 'PM2' };
  assert.strictEqual(signupService.profileFromEvent({ personType: 'member' }, member).memberId, 'member-1');
  assert.strictEqual(signupService.profileFromEvent({ personType: 'club', name: '友会甲', club: '友会俱乐部' }).club, '友会俱乐部');
  assert.strictEqual(signupService.profileFromEvent({ personType: 'guest', name: '宾客甲' }).club, '宾客');
  assert.strictEqual(signupService.profileFromEvent({ personType: 'club', name: '友会甲', club: '友会俱乐部', wechat: ' wx_friend ' }).wechat, 'wx_friend');
  assert.strictEqual(signupService.profileFromEvent({ personType: 'guest', name: '宾客甲', wechat: 'wx_guest' }).wechat, 'wx_guest');
  assert.strictEqual(signupService.profileFromEvent({ personType: 'member', wechat: 'ignored' }, member).wechat, undefined);
  const guest = signupService.profileFromEvent({ personType: 'guest', name: '宾客甲' });
  assert.strictEqual(guest.clubEn, 'Guest');
  assert.strictEqual(signupModel.personFromProfile(guest).clubEn, 'Guest');
  const legacyGuest = { rawName: '宾客甲', clubZh: '宾客', clubEn: '宾客' };
  assert.strictEqual(agendaUtil.createPerson(legacyGuest).clubEn, 'Guest');
  assert.strictEqual(common.agendaModel.createPerson(legacyGuest).clubEn, 'Guest');
  assert.strictEqual(pdfRenderer.getRowClub({ person: common.agendaModel.createPerson(legacyGuest) }, 'en'), 'Guest');
  assert.throws(() => signupService.profileFromEvent({ personType: 'club', name: '无俱乐部' }), /姓名和俱乐部/);
  assert.throws(() => signupService.profileFromEvent({ personType: 'guest', name: '宾客甲', wechat: 'x'.repeat(81) }), /80/);
  assert.strictEqual(signupService.canCreateSession({ ownerOpenid: 'owner' }, 'member-openid', { _id: 'member-1' }, false), true);
  assert.strictEqual(signupService.canCreateSession({ ownerOpenid: 'owner' }, 'guest-openid', null, false), false);
}

/**
 * 方法是什么：验证角色微信号的私有存储和读取。
 * 方法作用：覆盖公开报名、编辑页预设、更换报名人和取消后的联系方式。
 * 为什么添加：微信号不能混入公开议程人员对象或显示给下一位报名人。
 */
function testPrivateRoleContacts() {
  const template = agendaUtil.createDefaultTemplate();
  const oldAgenda = agendaUtil.createAgendaFromFacts({ rolePeople: { timer: { rawName: '原报名人', clubZh: '友会' } } }, template);
  const oldSlots = signupModel.buildRoleSlots(oldAgenda);
  const timer = oldSlots.find((slot) => slot.id === 'role:timer');
  Object.assign(timer, { occupied: true, preset: false, signupId: 'signup-old', signupOpenid: 'old-openid' });
  const existing = {
    ownerOpenid: 'owner', agenda: oldAgenda, signupSlots: oldSlots,
    signups: [{ id: 'signup-old', slotId: 'role:timer', name: '原报名人', wechat: 'wx_old' }], signupVersion: 1
  };
  assert.deepStrictEqual(signupService.editorContacts(existing), { 'role:timer': 'wx_old' });
  assert.strictEqual(signupModel.personFromProfile({ name: '原报名人', club: '友会', wechat: 'wx_old' }).wechat, undefined);

  const editedAgenda = agendaUtil.createAgendaFromFacts({ rolePeople: { timer: { rawName: '新报名人', clubZh: '友会' } } }, template);
  editedAgenda.signupVersion = 1;
  editedAgenda.signupSlots = signupModel.buildRoleSlots(editedAgenda);
  const state = saveAgenda.buildSaveState(existing, editedAgenda, template, {
    clubId: 1, openid: 'editor', updatedAt: '2026-12-13T00:00:00.000Z', roleContacts: { 'role:timer': 'wx_new' }
  });
  assert.strictEqual(state.payload.signups.length, 0);
  assert.deepStrictEqual(state.payload.roleContacts['role:timer'], { name: '新报名人', wechat: 'wx_new' });
  assert.strictEqual(JSON.stringify(state.responseAgenda).includes('wx_new'), false);
  assert.deepStrictEqual(signupService.editorContacts(state.payload), { 'role:timer': 'wx_new' });
  state.payload.signupSlots.find((slot) => slot.id === 'role:timer').occupied = false;
  assert.deepStrictEqual(signupService.editorContacts(state.payload), {});
}

/**
 * 方法是什么：测试报名页展示字段派生。
 * 方法作用：验证星期补算不会修改会议原始字段，并覆盖已提供星期和日期补算两种情况。
 * 为什么添加：报名页新增展示信息必须与议程会议数据保持隔离。
 */
function testSignupDisplayFields() {
  assert.strictEqual(signupService.resolveWeekdayLabel({ weekday: '周三', date: '2026-09-20' }), '周三');
  assert.strictEqual(signupService.resolveWeekdayLabel({ weekday: '周三' }, 'en'), 'Wednesday');
  assert.strictEqual(signupService.resolveWeekdayLabel({ date: '2026-09-23' }), '周三');
  assert.strictEqual(signupService.resolveWeekdayLabel({ date: '' }), '');
}

function testSignupAggregationKeys() {
  assert.strictEqual(signupModel.signupPersonKey({ memberId: 'member-1', openid: 'openid-a' }), signupModel.signupPersonKey({ memberId: 'member-1', openid: 'openid-b' }));
  assert.strictEqual(signupModel.signupPersonKey({ personType: 'guest', name: '宾客甲', club: '宾客' }), signupModel.signupPersonKey({ personType: 'guest', name: '宾客甲', club: '宾客' }));
  assert.strictEqual(signupModel.signupPersonKey({ memberId: 'member-1', name: '同名' }), signupModel.signupPersonKey({ memberId: 'member-2', name: '同名' }));
  assert.strictEqual(signupModel.signupPersonKey({ personType: 'guest', name: '同名', club: '宾客' }), signupModel.signupPersonKey({ personType: 'club', name: '同名', club: '其他俱乐部' }));
}

async function testPdfPreviewFileHandling() {
  await assert.rejects(() => pdfPreview.openCloudPdf({ cloud: { downloadFile: async () => { throw new Error('不应调用下载'); } } }, ''), /云文件标识为空/);
  await assert.rejects(() => pdfPreview.openCloudPdf({ cloud: { downloadFile: async () => ({ tempFilePath: '' }) } }, 'cloud://file'), /未返回本地文件路径/);
  const opened = [];
  const wxApi = {
    env: { USER_DATA_PATH: '/user-data' },
    cloud: { downloadFile: async () => ({ tempFilePath: '/tmp/agenda.pdf' }) },
    getFileSystemManager() {
      return {
        access({ success }) { success(); },
        saveFile({ filePath, success }) { success({ savedFilePath: filePath }); }
      };
    },
    openDocument(options) { opened.push(options); return Promise.resolve(); }
  };
  const openPath = await pdfPreview.openCloudPdf(wxApi, 'cloud://file', 'agenda.pdf');
  assert.strictEqual(openPath, '/user-data/' + openPath.split('/').pop());
  assert.strictEqual(opened.length, 1);
  let downloads = 0;
  const retryOpened = [];
  const retryApi = {
    env: { USER_DATA_PATH: 'wxfile://usr' },
    cloud: {
      async downloadFile() { downloads += 1; return { tempFilePath: 'http://tmp/cloud.pdf' }; },
      async getTempFileURL() { return { fileList: [{ status: 0, tempFileURL: 'https://example.com/agenda.pdf' }] }; }
    },
    downloadFile({ url, success }) {
      assert.strictEqual(url, 'https://example.com/agenda.pdf');
      success({ statusCode: 200, tempFilePath: 'http://tmp/url.pdf' });
    },
    request({ url, responseType, success }) {
      assert.strictEqual(url, 'https://example.com/agenda.pdf');
      assert.strictEqual(responseType, 'arraybuffer');
      success({ statusCode: 200, data: new ArrayBuffer(8) });
    },
    getFileSystemManager: () => ({ writeFile({ filePath, data, success }) {
      assert.ok(filePath.startsWith('wxfile://usr/'));
      assert.strictEqual(data.byteLength, 8);
      success();
    } }),
    async openDocument({ filePath }) {
      retryOpened.push(filePath);
      assert.ok(filePath.startsWith('wxfile://usr/'));
    }
  };
  assert.ok((await pdfPreview.openCloudPdf(retryApi, 'cloud://file')).startsWith('wxfile://usr/'));
  assert.strictEqual(retryOpened.length, 1);
  assert.strictEqual(downloads, 1);
  const failedApi = Object.assign({}, retryApi, { request({ fail }) { fail(new Error('network unavailable')); } });
  await assert.rejects(() => pdfPreview.openCloudPdf(failedApi, 'cloud://file'), /PDF 本地保存失败.*network unavailable/);
  const reopenPaths = [];
  const reopenApi = {
    cloud: {
      downloadFile: async () => ({ tempFilePath: '/tmp/stale.pdf' }),
      getTempFileURL: async () => ({ fileList: [{ status: 0, tempFileURL: 'https://example.com/agenda.pdf' }] })
    },
    downloadFile({ success }) { success({ statusCode: 200, tempFilePath: 'wxfile://usr/recovered.pdf' }); },
    async openDocument({ filePath }) {
      reopenPaths.push(filePath);
      if (filePath === '/tmp/stale.pdf') throw new Error('file missing');
    }
  };
  assert.strictEqual(await pdfPreview.openCloudPdf(reopenApi, 'cloud://file'), 'wxfile://usr/recovered.pdf');
  assert.deepStrictEqual(reopenPaths, ['/tmp/stale.pdf', 'wxfile://usr/recovered.pdf']);
}

function testSignupFeeUsesTemplateContent() {
  const template = common.agendaModel.createDefaultTemplate();
  template.locales.zh.fixedContent.fees = '入会费 500 元';
  template.locales.en.fixedContent.fees = 'Joining fee: CNY 500';
  template.locales.zh.fixedContent.venue = '统一地址';
  template.attendanceFee = '参会 20 元';
  assert.strictEqual(signupService.resolveSignupFee(template, 'zh'), '参会 20 元');
  assert.strictEqual(signupService.resolveSignupFee(template, 'en'), '参会 20 元');
  const legacy = common.agendaModel.createDefaultTemplate();
  legacy.locales.zh.attendanceFee = '旧参会费用';
  assert.strictEqual(common.agendaModel.normalizeTemplate(legacy).attendanceFee, '');
  delete legacy.attendanceFee;
  assert.strictEqual(common.agendaModel.normalizeTemplate(legacy).attendanceFee, '旧参会费用');
  const clientTemplate = agendaUtil.normalizeTemplate(template);
  const serverTemplate = common.agendaModel.normalizeTemplate(clientTemplate);
  assert.strictEqual(serverTemplate.attendanceFee, '参会 20 元');
  assert.strictEqual(serverTemplate.locales.zh.fixedContent.fees, '入会费 500 元');
  assert.strictEqual(serverTemplate.locales.en.fixedContent.fees, '入会费 500 元');
  assert.strictEqual(serverTemplate.locales.en.fixedContent.venue, '统一地址');
  const stored = JSON.parse(JSON.stringify(common.buildAgendaTemplatePayload(clientTemplate)));
  assert.strictEqual(stored.attendanceFee, '参会 20 元');
  assert.strictEqual(common.agendaModel.normalizeTemplate(stored).attendanceFee, '参会 20 元');
  assert.strictEqual(signupService.resolveSignupFee(common.agendaModel.createDefaultTemplate(), 'zh'), '');
}

/**
 * 方法是什么：在 Node 测试中加载编辑页 Page 定义。
 * 方法作用：使用最小微信全局对象捕获页面方法，便于验证按钮流程。
 * 为什么添加：保存和预览的先后顺序属于页面行为，纯领域测试无法覆盖。
 */
function loadEditorPageDefinition() {
  const editorPath = require.resolve('../miniprogram/pages/editor/editor');
  const previousGetApp = global.getApp;
  const previousPage = global.Page;
  const previousWx = global.wx;
  let definition;
  global.getApp = () => ({
    globalData: { identity: { role: 'admin' }, club: {} },
    isAdmin: () => true,
    setCurrentAgenda() {},
    async login() {}
  });
  global.Page = (value) => { definition = value; };
  global.wx = {};
  delete require.cache[editorPath];
  try {
    require(editorPath);
  } finally {
    if (previousGetApp === undefined) delete global.getApp; else global.getApp = previousGetApp;
    if (previousPage === undefined) delete global.Page; else global.Page = previousPage;
    if (previousWx === undefined) delete global.wx; else global.wx = previousWx;
  }
  return definition;
}

/**
 * 方法是什么：测试编辑页保存与预览按钮工作流。
 * 方法作用：确认独立保存只提示成功，预览则先保存并在用户确认缺失角色后打开 PDF。
 * 为什么添加：按钮点击后的实际顺序是本次回归的核心验收条件。
 */
async function testEditorSaveAndPreviewWorkflow() {
  const definition = loadEditorPageDefinition();
  const incompleteAgenda = agendaUtil.createAgendaFromFacts({
    meetingInfo: { meetingNo: '901', date: '2026-09-30', theme: '预览流程' }
  }, agendaUtil.createDefaultTemplate());
  incompleteAgenda._id = 'current';
  const events = [];
  const page = Object.assign({}, definition, {
    data: { agenda: incompleteAgenda, agendaGenerated: true, saving: false, previewing: false, validationDialogVisible: false },
    setData(update) { Object.assign(this.data, update); },
    async saveAgenda(options) { events.push({ type: 'save', options }); return incompleteAgenda; },
    async openPdfPreview(id) { events.push({ type: 'pdf', id }); }
  });
  await page.goPreview();
  assert.strictEqual(events[0].type, 'save');
  assert.strictEqual(events[0].options.silent, true, '预览保存不应用 toast 遮挡缺失提示');
  assert.strictEqual(events.some((event) => event.type === 'pdf'), false, '未确认缺失角色前不应生成 PDF');
  assert.strictEqual(page.data.validationDialogVisible, true);
  assert.ok(page.data.validationErrors.some((message) => message.includes('尚未报名')));
  await page.continuePreview();
  assert.strictEqual(events[1].type, 'pdf');
  assert.strictEqual(events[1].id, 'current');

  const cloudModule = require('../miniprogram/utils/cloud');
  const originalShowSuccess = cloudModule.showSuccess;
  let successMessage = '';
  cloudModule.showSuccess = (message) => { successMessage = message; };
  events.length = 0;
  try {
    await page.saveAgendaFromButton();
  } finally {
    cloudModule.showSuccess = originalShowSuccess;
  }
  assert.deepStrictEqual(events.map((event) => event.type), ['save']);
  assert.strictEqual(successMessage, '已保存');
}

async function testEditorPreviewWaitsForUploadedImage() {
  const definition = loadEditorPageDefinition();
  const meetingService = require('../miniprogram/services/meeting-service');
  const originalSave = meetingService.save;
  const agenda = agendaUtil.createEmptyAgenda();
  agenda._id = 'current';
  let finishUpload;
  const upload = new Promise((resolve) => { finishUpload = resolve; });
  const saved = [];
  const page = Object.assign({}, definition, {
    data: { agenda, template: agendaUtil.createDefaultTemplate(), saving: false, previewing: false, signupData: null },
    signupRequestVersion: 0,
    qrUploadPromise: upload,
    setData(update) { Object.assign(this.data, update); },
    setAgenda(value) { this.data.agenda = value; }
  });
  meetingService.save = async (value) => {
    saved.push(value.assets.meetingGroupQr);
    return { agenda: Object.assign({}, value, { signupSlots: [] }) };
  };
  try {
    const pending = page.saveAgenda({ silent: true });
    assert.deepStrictEqual(saved, []);
    agenda.assets.meetingGroupQr = 'cloud://new-qr';
    finishUpload(true);
    await pending;
    assert.deepStrictEqual(saved, ['cloud://new-qr']);
    assert.strictEqual(page.data.agenda.assets.meetingGroupQr, 'cloud://new-qr');
  } finally {
    meetingService.save = originalSave;
  }
}

/**
 * 方法是什么：测试预览导出前的完整表单校验。
 * 方法作用：验证会议基础信息、流程人员、俱乐部和备稿项目缺失时均会阻止提交。
 * 为什么添加：草稿允许不完整，但进入预览前必须确保所有可见表单项都有值。
 */
function testAgendaPreviewValidation() {
  const template = agendaUtil.createDefaultTemplate();
  const agenda = agendaUtil.createAgendaFromFacts({
    meetingInfo: { meetingNo: '800', date: '2026-07-20', theme: '完整性测试', language: 'zh' },
    rolePeople: {
      meetingManager: { rawName: '经理' },
      memberReception: { rawName: '会员SAA' },
      venueIntroduction: { rawName: '宾客SAA' },
      toastmaster: { rawName: '主持人' },
      photographer: { rawName: '摄影师' },
      timer: { rawName: '时间官' },
      ahCounter: { rawName: '哼哈官' },
      grammarian: { rawName: '语法师' },
      generalEvaluator: { rawName: '总点评' },
      tableTopicsMaster: { rawName: '即兴主持人' },
      tableTopicsEvaluator: { rawName: '即兴点评' },
      nextMeetingHost: { rawName: '下期主持人' }
    },
    preparedSpeeches: [{
      titleZh: '测试演讲',
      duration: 7,
      pathway: { code: 'L1P1', fullLabelZh: 'L1P1 破冰演讲', objectiveZh: '介绍自己并完成一篇破冰演讲。' },
      speaker: { rawName: '演讲者' },
      evaluator: { rawName: '点评者' }
    }]
  }, template);
  assert.deepStrictEqual(agendaUtil.validateAgendaForPreview(agenda), []);
  const missingRoleAgenda = agendaUtil.cloneJson(agenda);
  const missingTimer = missingRoleAgenda.sections.find((section) => section.id === 'facilitatorIntroduction').children.find((row) => row.roleKey === 'timer');
  missingTimer.person = agendaUtil.createPerson({});
  assert.ok(agendaUtil.validateAgendaForPreview(missingRoleAgenda).includes('计时员尚未报名'));
  const legacyAgenda = agendaUtil.cloneJson(agenda);
  const facilitator = legacyAgenda.sections.find((section) => section.id === 'facilitatorIntroduction');
  facilitator.children.push({ id: 'legacy-icebreaker', moduleKind: 'icebreaker', titleZh: '破冰', duration: 0, personMode: 'editable', person: {} });
  legacyAgenda.sections.push({ id: 'specialSession', type: 'row', enabled: true, row: { id: 'specialSession', titleZh: '特别主题环节', duration: 25, personMode: 'editable', person: {} } });
  const normalized = agendaUtil.normalizeAgenda(legacyAgenda, template);
  assert.deepStrictEqual(agendaUtil.validateAgendaForPreview(normalized), []);
  assert.strictEqual(normalized.sections.find((section) => section.id === 'facilitatorIntroduction').children.some((row) => row.id === 'legacy-icebreaker'), false);
  const withManualIcebreaker = agendaUtil.addDynamicModule(normalized, 'icebreaker');
  const manualIcebreakerErrors = agendaUtil.validateAgendaForPreview(withManualIcebreaker);
  assert.ok(manualIcebreakerErrors.some((message) => message.includes('破冰')));
  assert.strictEqual(withManualIcebreaker.sections.find((section) => section.id === 'facilitatorIntroduction').children.slice(-1)[0].moduleKind, 'icebreaker');
  const preparedBlock = agenda.sections.find((section) => section.id === 'preparedSpeech').children[0];
  preparedBlock.pathway.objectiveZh = '';
  assert.deepStrictEqual(agendaUtil.validateAgendaForPreview(agenda), []);
  preparedBlock.pathway = { code: 'OTHER', fullLabelZh: '其他', objectiveZh: '', isOther: true };
  assert.ok(agendaUtil.validateAgendaForPreview(agenda).some((message) => message.includes('项目描述不能为空')));
  preparedBlock.pathway = { code: 'L1P1', fullLabelZh: 'L1P1 破冰演讲', objectiveZh: '' };
  agenda.meetingInfo.theme = '';
  preparedBlock.speaker.clubZh = '';
  const errors = agendaUtil.validateAgendaForPreview(agenda);
  assert.ok(errors.includes('会议主题不能为空'));
  assert.ok(errors.some((message) => message.includes('演讲者俱乐部不能为空')));
}

/**
 * 方法是什么：测试模板开关和旧议程升级。
 * 方法作用：验证固定特殊主题已移除，且旧 roleKey 草稿能转换为 AgendaV2。
 * 为什么添加：上线后现有七天草稿和超管模板设置都必须继续生效。
 */
function testTemplateAndLegacyUpgrade() {
  const template = agendaUtil.createDefaultTemplate();
  const cleanedLegacyTemplate = agendaUtil.normalizeTemplate({
    settings: { specialSessionEnabled: true },
    agendaRules: [
      { id: 'tableTopicsIcebreaker', titleZh: '破冰', duration: 5 },
      { id: 'specialSession', titleZh: '特别主题环节', duration: 25 }
    ]
  });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(cleanedLegacyTemplate.settings, 'specialSessionEnabled'), false);
  assert.strictEqual(cleanedLegacyTemplate.agendaRules.some((rule) => rule.id === 'tableTopicsIcebreaker' || rule.id === 'specialSession'), false);
  const normalized = agendaUtil.createAgendaFromFacts({ preparedSpeeches: [{ duration: 6 }, { duration: 7 }] }, template);
  assert.strictEqual(normalized.sections.some(function hasSpecial(section) { return section.id === 'specialSession'; }), false);
  assert.strictEqual(normalized.computedEndTime, '21:04');
  const oldDraft = agendaUtil.createAgendaFromFacts({}, template);
  const oldOpeningRemarks = oldDraft.sections.find((section) => section.id === 'opening').children.find((row) => row.id === 'openingRemarks');
  oldOpeningRemarks.duration = 0;
  oldOpeningRemarks.showDuration = false;
  oldDraft.sections.find((section) => section.id === 'opening').children.unshift({ id: 'openingIcebreaker', duration: 3 });
  oldDraft.sections.find((section) => section.id === 'tableTopics').children.push({ id: 'tableTopicsIcebreaker', duration: 0 });
  oldDraft.sections.push({ id: 'specialSession', type: 'row', enabled: true, row: { id: 'specialSession', duration: 25 } });
  const oldPhotographer = oldDraft.sections.find((section) => section.id === 'facilitatorIntroduction').children.find((row) => row.id === 'photographer');
  delete oldPhotographer.transitionExempt;
  const upgradedDraft = agendaUtil.normalizeAgenda(oldDraft, template);
  assert.strictEqual(upgradedDraft.sections.find((section) => section.id === 'opening').children.some((row) => row.id === 'openingIcebreaker'), false);
  assert.strictEqual(upgradedDraft.sections.find((section) => section.id === 'opening').children.find((row) => row.id === 'openingRemarks').duration, 3);
  assert.strictEqual(upgradedDraft.sections.find((section) => section.id === 'tableTopics').children.some((row) => row.id === 'tableTopicsIcebreaker'), false);
  assert.strictEqual(upgradedDraft.sections.some((section) => section.id === 'specialSession'), false);
  assert.strictEqual(upgradedDraft.sections.find((section) => section.id === 'facilitatorIntroduction').duration, 11);
  const legacy = agendaUtil.normalizeAgenda({
    meetingInfo: { meetingNo: '700', startTime: '19:30', endTime: '21:30' },
    items: [
      { id: 'manager', roleKey: 'meetingManager', person: { rawName: '经理' } },
      { id: 'speech', type: 'preparedSpeech', titleZh: '旧备稿', duration: 6, person: { rawName: '旧演讲者' }, speech: { evaluator: { rawName: '旧点评者' } } }
    ]
  }, agendaUtil.createDefaultTemplate());
  assert.strictEqual(legacy.schemaVersion, 2);
  assert.ok(legacy.warnings.includes('议程已从旧版结构自动升级'));
  assert.strictEqual(legacy.sections.find(function findPreparation(section) { return section.id === 'preparation'; }).row.person.rawName, '经理');

  const firstTemplate = agendaUtil.createDefaultTemplate();
  firstTemplate.updatedAt = '2026-07-16T00:00:00.000Z';
  const currentAgenda = agendaUtil.createAgendaFromFacts({}, firstTemplate);
  currentAgenda.sections.find(function findTopics(section) { return section.id === 'tableTopics'; }).children.find(function findSpeech(row) { return row.id === 'tableTopicsSpeech'; }).duration = 18;
  const nextTemplate = agendaUtil.cloneJson(firstTemplate);
  nextTemplate.updatedAt = '2026-07-17T00:00:00.000Z';
  nextTemplate.agendaRules.find(function findVenue(rule) { return rule.id === 'venueIntroduction'; }).duration = 3;
  nextTemplate.agendaRules.find(function findVenue(rule) { return rule.id === 'venueIntroduction'; }).titleEn = 'Updated Guest SAA Briefing';
  nextTemplate.agendaRules.find(function findSpeechRule(rule) { return rule.id === 'tableTopicsSpeech'; }).duration = 20;
  const refreshed = agendaUtil.normalizeAgenda(currentAgenda, nextTemplate);
  assert.strictEqual(refreshed.sections.find(function findVenueSection(section) { return section.id === 'venueIntroduction'; }).row.duration, 3, '锁定时长应跟随模板更新');
  assert.strictEqual(refreshed.sections.find(function findVenueTitle(section) { return section.id === 'venueIntroduction'; }).row.titleEn, 'Updated Guest SAA Briefing', '英文锁定标题应跟随模板更新');
  assert.strictEqual(refreshed.sections.find(function findTopicsSection(section) { return section.id === 'tableTopics'; }).children.find(function findMemberSpeech(row) { return row.id === 'tableTopicsSpeech'; }).duration, 18, '会员动态时长不应被模板覆盖');
}

/**
 * 方法是什么：测试双语模板迁移和模板时间锚点。
 * 方法作用：验证旧中文文案进入 locale、英文默认文案可用，且编辑页时间不能覆盖模板锚点。
 * 为什么添加：模板语言和时间来源是本次重构的核心数据契约。
 */
function testLocalizedTemplateAndAnchors() {
  const migrated = agendaUtil.normalizeTemplate({ fixedContent: { clubTitle: '旧中文模板' } });
  assert.strictEqual(migrated.locales.zh.fixedContent.clubTitle, '旧中文模板');
  assert.ok(migrated.locales.en.fixedContent.clubTitle.includes('Club Name'));
  const englishView = agendaUtil.resolveTemplateLocale(migrated, 'en');
  assert.strictEqual(englishView.activeLanguage, 'en');
  assert.strictEqual(englishView.timerRules[0][0], 'Timer Signals');

  const template = agendaUtil.createDefaultTemplate();
  template.settings.signInTime = '18:45';
  template.settings.mainStartTime = '20:00';
  const agenda = agendaUtil.createAgendaFromFacts({ meetingInfo: { startTime: '10:00' } }, template);
  const openingRemarks = agenda.sections.find((section) => section.id === 'opening').children.find((row) => row.id === 'openingRemarks');
  const tableTopics = agenda.sections.find((section) => section.id === 'tableTopics');
  assert.strictEqual(openingRemarks.duration, 3);
  assert.strictEqual(openingRemarks.showDuration, true);
  assert.strictEqual(tableTopics.children.some((row) => row.id === 'tableTopicsIcebreaker'), false);
  assert.strictEqual(agenda.sections.find((section) => section.id === 'signIn').startTime, '18:45');
  assert.strictEqual(agenda.sections.find((section) => section.id === 'venueIntroduction').startTime, '20:00');
  agenda.sections.forEach((section) => { section.startTime = '01:01'; });
  const normalized = agendaUtil.normalizeAgenda(agenda, template);
  assert.strictEqual(normalized.sections.find((section) => section.id === 'venueIntroduction').startTime, '20:00');
}

/**
 * 方法是什么：测试动态模块顺序、语言门控和会后计时。
 * 方法作用：覆盖五类模块默认值、Free Talk 英文显示和面试不改变会议结束时间。
 * 为什么添加：动态模块必须在保存、预览和 PDF 共用模型中保持确定行为。
 */
function testDynamicAgendaModules() {
  const template = agendaUtil.createDefaultTemplate();
  let agenda = agendaUtil.createEmptyAgenda();
  assert.strictEqual(agenda.assets.meetingGroupQr, '', '初始化议程不应保留模板默认二维码');
  agenda.assets.meetingGroupQr = 'cloud://meeting-group-upload.png';
  agenda = agendaUtil.normalizeAgenda(agenda, template);
  assert.strictEqual(agenda.assets.meetingGroupQr, 'cloud://meeting-group-upload.png', '已上传的会议群二维码应继续保留');
  agenda.meetingInfo.language = 'en';
  agenda = agendaUtil.addDynamicModule(agenda, 'workshop');
  agenda = agendaUtil.addDynamicModule(agenda, 'freeTalk');
  agenda = agendaUtil.addDynamicModule(agenda, 'educationAward');
  agenda = agendaUtil.addDynamicModule(agenda, 'memberInterview');
  agenda = agendaUtil.addDynamicModule(agenda, 'icebreaker');
  agenda = agendaUtil.normalizeAgenda(agenda, template);
  const order = agenda.sections.map((section) => section.moduleKind || section.id);
  assert.ok(order.indexOf('freeTalk') < order.indexOf('break'));
  assert.ok(order.indexOf('break') < order.indexOf('workshop'));
  const freeTalkRow = agenda.sections.find((section) => section.moduleKind === 'freeTalk').row;
  assert.strictEqual(freeTalkRow.duration, 10);
  assert.strictEqual(freeTalkRow.personMode, 'none');
  assert.strictEqual(freeTalkRow.clubMode, 'none');
  assert.strictEqual(freeTalkRow.person.rawName, '');
  assert.strictEqual(freeTalkRow.person.clubEn, '');
  freeTalkRow.topic = 'A surprising idea';
  const freeTalkSection = agenda.sections.find((section) => section.moduleKind === 'freeTalk');
  assert.strictEqual(agendaUtil.flattenAgendaRows(agenda).find((row) => row.id === `${freeTalkSection.id}-topic`).topic, 'Free Talk Topic: A surprising idea');
  assert.strictEqual(agenda.sections.find((section) => section.moduleKind === 'workshop').row.duration, 30);
  const workshop = agenda.sections.find((section) => section.moduleKind === 'workshop');
  workshop.row.topic = '工作坊主题';
  assert.strictEqual(agenda.sections.find((section) => section.moduleKind === 'educationAward').row.duration, 10);
  const facilitator = agenda.sections.find((section) => section.id === 'facilitatorIntroduction');
  const photographer = facilitator.children.find((row) => row.id === 'photographer');
  assert.strictEqual(photographer.duration, 0);
  assert.strictEqual(photographer.transitionExempt, true);
  assert.strictEqual(facilitator.children[facilitator.children.length - 1].moduleKind, 'icebreaker');
  assert.strictEqual(facilitator.children[facilitator.children.length - 1].duration, 5);
  assert.strictEqual(facilitator.duration, 17);
  const end = agenda.sections.find((section) => section.id === 'end');
  const interview = agenda.sections.find((section) => section.moduleKind === 'memberInterview');
  assert.strictEqual(interview.row.duration, 3);
  assert.strictEqual(interview.startTime, end.startTime);
  assert.strictEqual(agenda.computedEndTime, end.startTime);

  agenda.meetingInfo.language = 'zh';
  agenda = agendaUtil.normalizeAgenda(agenda, template);
  const freeTalk = agenda.sections.find((section) => section.moduleKind === 'freeTalk');
  assert.strictEqual(freeTalk.startTime, '');
  assert.strictEqual(freeTalk.duration, 0);
  const flattened = agendaUtil.flattenAgendaRows(agenda);
  assert.strictEqual(flattened.find((row) => row.type === 'workshopTopic').topic, '工作坊主题');
  assert.strictEqual(flattened.some((row) => row.moduleKind === 'freeTalk'), false);
  assert.strictEqual(flattened.some((row) => row.id === 'openingIcebreaker'), false);
  assert.strictEqual(flattened.some((row) => row.id === 'specialSession'), false);
  assert.strictEqual(flattened.some((row) => row.moduleKind === 'icebreaker'), true);
  assert.strictEqual(flattened.find((row) => row.id === 'vote').isGroup, true);
  assert.strictEqual(flattened.find((row) => row.moduleKind === 'educationAward').isGroup, true);
  assert.strictEqual(flattened.find((row) => row.moduleKind === 'memberInterview').isGroup, true);

  agenda = agendaUtil.addDynamicModule(agenda, 'tableTopics');
  const restoredTopics = agenda.sections.find((section) => section.id === 'tableTopics');
  assert.strictEqual(restoredTopics.enabled, true);
  assert.strictEqual(restoredTopics.children.find((row) => row.id === 'topicExplanation').person.rawName, '');
}

function testEnglishAgendaCompatibility() {
  const template = agendaUtil.createDefaultTemplate();
  let agenda = agendaUtil.createAgendaFromFacts({ meetingInfo: { language: 'en' } }, template);
  assert.strictEqual(agenda.sections.filter((section) => section.moduleKind === 'freeTalk').length, 1, '英文会议应自动增加一个 Free Talk');
  const freeTalkSection = agenda.sections.find((section) => section.moduleKind === 'freeTalk');
  assert.strictEqual(agendaUtil.flattenAgendaRows(agenda).find((row) => row.id === `${freeTalkSection.id}-topic`).topic, 'Free Talk Topic');
  assert.strictEqual(common.agendaModel.flattenAgendaRows(agenda).find((row) => row.id === `${freeTalkSection.id}-topic`).topic, 'Free Talk Topic');
  assert.ok(agenda.sections.findIndex((section) => section.moduleKind === 'freeTalk') < agenda.sections.findIndex((section) => section.id === 'break'), 'Free Talk 应位于休息前');

  agenda.sections = agenda.sections.filter((section) => section.moduleKind !== 'freeTalk');
  agenda = agendaUtil.normalizeAgenda(agenda, template);
  assert.strictEqual(agenda.sections.some((section) => section.moduleKind === 'freeTalk'), false, '当前会议删除 Free Talk 后不应重新补入');

  const legacyEnglish = agendaUtil.createAgendaFromFacts({ meetingInfo: { language: 'en' } }, template);
  legacyEnglish.sections = legacyEnglish.sections.filter((section) => section.moduleKind !== 'freeTalk');
  delete legacyEnglish.autoModules;
  const upgraded = agendaUtil.normalizeAgenda(legacyEnglish, template);
  assert.strictEqual(upgraded.sections.filter((section) => section.moduleKind === 'freeTalk').length, 1, '旧英文会议应首次自动补入 Free Talk');

  const introduction = upgraded.sections.find((section) => section.id === 'facilitatorIntroduction');
  introduction.children.find((row) => row.roleKey === 'timer').person = agendaUtil.createPerson({ rawName: '时间官', displayNameEn: 'Timer Person' });
  const synced = agendaUtil.calculateAgenda(upgraded, template);
  const report = synced.sections.find((section) => section.id === 'facilitatorReport');
  assert.strictEqual(report.children.find((row) => row.roleKey === 'timer').person.displayNameEn, 'Timer Person', '促进者报告应同步介绍环节人员');
  const topics = synced.sections.find((section) => section.id === 'tableTopics');
  assert.strictEqual(topics.children.find((row) => row.id === 'tableTopicsSpeech').person.displayNameEn, 'Random speakers');
  assert.strictEqual(synced.sections.find((section) => section.id === 'vote').row.person.clubEn, 'All');
}

/**
 * 方法是什么：测试接龙会议语言识别。
 * 方法作用：验证明确英文标志选择英文模板，普通接龙仍回退中文。
 * 为什么添加：Free Talk 和模板文案选择依赖稳定的语言字段。
 */
function testMeetingLanguageDetection() {
  const english = parser.parseAgendaByRules('示例俱乐部第800期英文会议，欢迎大家报名角色\n时间：2026年7月8日周三 19:30-21:30', [], []);
  const chinese = parser.parseAgendaByRules('示例俱乐部第801期中文会议，欢迎大家报名角色\n时间：2026年7月8日周三 19:30-21:30', [], []);
  assert.strictEqual(english.meetingInfo.language, 'en');
  assert.strictEqual(english.meetingInfo.meetingNo, '800');
  assert.strictEqual(chinese.meetingInfo.language, 'zh');
  assert.strictEqual(chinese.meetingInfo.meetingNo, '801');

  const aiAgenda = parser.buildAgendaFromAi({
    rawText: '#接龙\n【示例俱乐部第760期中文会议】',
    meetingInfo: { meetingNo: '', language: 'en' }
  }, [], []);
  assert.strictEqual(aiAgenda.meetingInfo.meetingNo, '760');
  assert.strictEqual(aiAgenda.meetingInfo.language, 'zh');

  const restored = agendaUtil.normalizeAgenda(Object.assign({}, aiAgenda, {
    meetingInfo: Object.assign({}, aiAgenda.meetingInfo, { meetingNo: '' })
  }));
  assert.strictEqual(restored.meetingInfo.meetingNo, '760');
}

/**
 * 方法是什么：测试角色报名占位符清洗。
 * 方法作用：验证太阳、玫瑰和空值不会进入演讲者字段，并覆盖 AI 结果二次清洗。
 * 为什么添加：接龙使用装饰符号表示角色空缺，误当姓名会污染编辑页和 PDF。
 */
function testEmptyRolePlaceholders() {
  const text = [
    '示例俱乐部第802期中文会议，欢迎大家报名角色',
    '会议经理：☀️',
    '总主持人：🌞',
    '时间官：🌹',
    '摄影师：[sun]',
    '语法师：[太阳]',
    '总体点评：玫瑰花',
    '即兴主持人：'
  ].join('\n');
  const agenda = parser.parseAgendaByRules(text, [], []);
  ['meetingManager', 'toastmaster', 'timer', 'photographer', 'grammarian', 'generalEvaluator', 'tableTopicsMaster'].forEach(function assertEmpty(key) {
    assert.strictEqual(agenda.roles[key].rawName, '', `${key} 应保持空白`);
  });

  const aiAgenda = parser.buildAgendaFromAi({
    meetingInfo: { meetingNo: '802', language: 'zh' },
    roles: {
      timer: { key: 'timer', rawName: '🌹' },
      grammarian: { key: 'grammarian', rawName: '[太阳]' }
    }
  }, [], []);
  assert.strictEqual(aiAgenda.roles.timer.rawName, '');
  assert.strictEqual(aiAgenda.roles.grammarian.rawName, '');
  assert.strictEqual(parser.cleanRoleSignupValue('[sun]'), '');

  const preparedAgenda = parser.buildAgendaFromAi({
    meetingInfo: { meetingNo: '802', language: 'zh' },
    preparedSpeeches: [{ speakerRawName: '[sun]', evaluatorRawName: '🌹', projectCode: 'L1P1' }]
  }, [], []);
  const preparedBlock = preparedAgenda.sections.find((section) => section.id === 'preparedSpeech').children[0];
  assert.strictEqual(preparedBlock.speaker.rawName, '');
  assert.strictEqual(preparedBlock.evaluator.rawName, '');

  const openingRow = aiAgenda.sections.find((section) => section.id === 'opening').children.find((row) => row.id === 'openingRemarks');
  assert.strictEqual(openingRow.person.rawName, '会长');
  assert.strictEqual(openingRow.permissions.memberPerson, true);
}

/**
 * 方法是什么：测试集合不存在错误识别。
 * 方法作用：覆盖 CloudBase 数字错误码和文本错误两种返回形式。
 * 为什么添加：新环境必须自动创建 agenda_templates 和 agendas，而不是首次读取直接失败。
 */
function testCollectionMissingError() {
  assert.strictEqual(common.isCollectionMissingError({ errCode: -502005 }), true);
  assert.strictEqual(common.isCollectionMissingError({ message: 'database collection not exists' }), true);
  assert.strictEqual(common.isCollectionMissingError({ errCode: -502003 }), false);
}

/**
 * 方法是什么：测试 PDF 导出文件名。
 * 方法作用：确认云函数按北京时间输出固定的日期格式和 PDF 扩展名。
 * 为什么添加：手机文档页和云存储必须显示用户指定的 Bilingual-Aganda 文件名。
 */
function testPdfExportFileName() {
  assert.strictEqual(exportAgendaPdf.buildPdfFileName(Date.UTC(2026, 7, 4, 16, 0, 0)), 'Bilingual-Aganda-20260805.pdf');
  assert.strictEqual(exportAgendaPdf.buildPdfCloudPath('Bilingual-Aganda-20260805.pdf', 123), 'agenda-pdfs/123-Bilingual-Aganda-20260805.pdf');
}

/**
 * 方法是什么：测试首次导出 PDF 时自动初始化导出记录集合。
 * 方法作用：确认 exportAgendaPdf 不会直接向不存在的 pdf_exports 集合写入。
 * 为什么添加：新环境没有手工创建该集合时，导出 PDF 仍必须成功。
 */
async function testExportRecordCollectionInitialization() {
  let requestedCollection = '';
  let attempts = 0;
  const ensureCollection = async function ensureCollection(name) {
    requestedCollection = name;
    return {
      async add() {
        attempts += 1;
        if (attempts < 3) {
          const error = new Error('database collection not exists');
          error.errCode = -502005;
          throw error;
        }
        return { _id: 'export-1' };
      }
    };
  };
  const exportId = await exportAgendaPdf.saveExportRecord('agenda-1', 'zh', 'cloud://pdf', 'test-openid-a', ensureCollection, async function wait() {});
  assert.strictEqual(requestedCollection, 'pdf_exports');
  assert.strictEqual(attempts, 3);
  assert.strictEqual(exportId, 'export-1');

  const missingExportId = await exportAgendaPdf.saveExportRecord('agenda-1', 'zh', 'cloud://pdf', 'test-openid-a', async function missingCollection() {
    const error = new Error('database collection not exists');
    error.errCode = -502005;
    throw error;
  });
  assert.strictEqual(missingExportId, '');
}

/**
 * 方法是什么：测试会员选择候选排序和议程保存载荷。
 * 方法作用：覆盖会员 picker 的稳定顺序以及 JSON 草稿的规范化存储形状。
 * 为什么添加：会员查询不能依赖数据库排序索引，保存结果也必须保持完整 AgendaV2。
 */
function testMemberOptionsAndAgendaPayload() {
  const sorted = lookupOptions.sortMembers([
    { _id: '2', nameZh: '示例乙' },
    { _id: '1', nameZh: '示例甲' },
    { _id: '3', nameEn: 'Member C' }
  ]);
  assert.deepStrictEqual(sorted.map((member) => member._id), ['1', '2', '3']);

  const agenda = agendaUtil.createAgendaFromFacts({ meetingInfo: { theme: '保存测试' } }, agendaUtil.createDefaultTemplate());
  agenda.bestAwards = { preparedSpeech: '甲', tableTopics: '乙', role: '丙', evaluator: '丁' };
  agenda._id = 'temporary-id';
  agenda.expiresAt = '2026-07-25T00:00:00.000Z';
  agenda.signupPublicId = 'current';
  agenda.signupSlots = [{ id: 'role:timer' }];
  agenda.signups = [{ id: 'signup-timer' }];
  agenda.signupVersion = 3;
  const payload = saveAgenda.buildAgendaPayload(agenda, agendaUtil.createDefaultTemplate());
  assert.strictEqual(payload.schemaVersion, 2);
  assert.strictEqual(payload.meetingInfo.theme, '保存测试');
  assert.deepStrictEqual(payload.bestAwards, { preparedSpeech: '甲', tableTopics: '乙', role: '丙', evaluator: '丁' });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(payload, '_id'), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(payload, 'expiresAt'), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(payload, 'signupPublicId'), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(payload, 'signupSlots'), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(payload, 'signups'), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(payload, 'signupVersion'), false);

  const serverAgenda = agendaUtil.createAgendaFromFacts({
    meetingInfo: { meetingNo: '900', theme: '服务端会议' },
    rolePeople: { timer: { rawName: '最新报名人', clubZh: '示例俱乐部' } }
  }, agendaUtil.createDefaultTemplate());
  const serverSlots = signupModel.buildRoleSlots(serverAgenda);
  const serverTimerSlot = serverSlots.find((slot) => slot.id === 'role:timer');
  Object.assign(serverTimerSlot, { occupied: true, preset: false, signupId: 'signup-timer', signupOpenid: 'openid-timer' });
  const staleAgenda = agendaUtil.cloneJson(serverAgenda);
  staleAgenda.signupVersion = 1;
  staleAgenda.sections.forEach((section) => (section.children || []).forEach((row) => {
    if (row.roleKey === 'timer') row.person = agendaUtil.createPerson({ rawName: '过期编辑值', clubZh: '过期俱乐部' });
  }));
  staleAgenda.signupSlots = signupModel.buildRoleSlots(staleAgenda);
  const saveState = saveAgenda.buildSaveState({
    _id: 'current',
    ownerOpenid: 'owner-openid',
    agenda: serverAgenda,
    signupSlots: serverSlots,
    signups: [{ id: 'signup-timer', slotId: 'role:timer', name: '最新报名人' }],
    signupVersion: 2
  }, staleAgenda, agendaUtil.createDefaultTemplate(), {
    clubId: 1,
    openid: 'editor-openid',
    updatedAt: '2026-09-30T00:00:00.000Z'
  });
  const savedTimerRows = [];
  saveState.responseAgenda.sections.forEach((section) => (section.children || []).forEach((row) => {
    if (row.roleKey === 'timer') savedTimerRows.push(row);
  }));
  assert.strictEqual(saveState.versionReconciled, true, '报名版本变化时应自动合并而不是拒绝保存');
  assert.ok(savedTimerRows.every((row) => row.person.rawName === '最新报名人'), '过期编辑值不得覆盖最新报名');
  assert.strictEqual(saveState.payload.signups[0].id, 'signup-timer');
  assert.strictEqual(saveState.responseAgenda.signupVersion, 2);
  assert.strictEqual(saveState.payload.ownerOpenid, 'owner-openid');

  const attendanceVersionAgenda = agendaUtil.cloneJson(serverAgenda);
  attendanceVersionAgenda.signupVersion = 1;
  attendanceVersionAgenda.signupSlots = agendaUtil.cloneJson(serverSlots);
  const localRoleBooking = attendanceVersionAgenda.sections.find((section) => section.id === 'closing').children.find((row) => row.roleKey === 'nextMeetingHost');
  localRoleBooking.person = agendaUtil.createPerson({ rawName: '本地预定人', clubZh: '示例俱乐部' });
  const attendanceSaveState = saveAgenda.buildSaveState({
    _id: 'current',
    ownerOpenid: 'owner-openid',
    agenda: serverAgenda,
    signupSlots: serverSlots,
    signups: [{ id: 'signup-timer', slotId: 'role:timer', name: '最新报名人' }, { id: 'attendance-only', slotId: '', name: '参会人' }],
    signupVersion: 2
  }, attendanceVersionAgenda, agendaUtil.createDefaultTemplate(), {
    clubId: 1,
    openid: 'editor-openid',
    updatedAt: '2026-09-30T00:00:00.000Z'
  });
  const savedRoleBooking = attendanceSaveState.responseAgenda.sections.find((section) => section.id === 'closing').children.find((row) => row.roleKey === 'nextMeetingHost');
  assert.strictEqual(savedRoleBooking.person.rawName, '本地预定人', '仅参会报名的版本变化不应丢失本地角色编辑');

  const legacyAgenda = agendaUtil.createAgendaFromFacts({
    rolePeople: { tableTopicsMaster: { rawName: '示例甲', clubZh: '默认俱乐部' } }
  }, agendaUtil.createDefaultTemplate());
  exportAgendaPdf.hydrateAgendaMembers(legacyAgenda, [{
    _id: 'member-wennai',
    nameZh: '示例甲',
    nameEn: 'Member A',
    educationAwards: '三冠王',
    educationProgress: 'MS',
    pathNameZh: '战略关系',
    officerTitleZh: '教育副会长',
    officerTitleEn: 'VPE'
  }]);
  const topicsMaster = legacyAgenda.sections.find((section) => section.id === 'tableTopics').children.find((row) => row.id === 'topicExplanation').person;
  assert.strictEqual(pdfRenderer.formatPersonName(topicsMaster, 'zh'), '示例甲(三冠王)<教育副会长>', '旧议程姓名应从会员库补齐教育奖项和职位');
}

/**
 * 方法是什么：测试公开会议摘要字段。
 * 方法作用：确认宾客首页能够取得当前期数和已有报名页标识。
 * 为什么添加：宾客不能创建报名页，只能通过摘要进入管理员已开放的报名页。
 */
function testPublicMeetingSummary() {
  const summary = agendaQuery.toMeetingSummary({
    _id: common.CURRENT_AGENDA_ID,
    signupPublicId: common.CURRENT_AGENDA_ID,
    meetingSummary: { meetingNo: '888', date: '2026-08-16', startTime: '19:30', endTime: '21:30' }
  });
  assert.strictEqual(summary.meetingNo, '888');
  assert.strictEqual(summary._id, 'current');
  assert.strictEqual(summary.signupPublicId, 'current');
}

/**
 * 方法是什么：测试全局单例记录和固定报名页路由。
 * 方法作用：确认迁移生成 current 文档，前端入口与分享均不再携带会议参数。
 * 为什么添加：固定链接必须在管理员重置会议后继续指向同一份全局数据。
 */
function testSingletonAgendaAndSignupRoute() {
  assert.strictEqual(common.CURRENT_AGENDA_ID, 'current');
  assert.strictEqual(singletonAgendaMigration.CURRENT_AGENDA_ID, 'current');
  const record = singletonAgendaMigration.buildCurrentRecord(agendaUtil.createDefaultTemplate(), '2026-08-16T08:00:00.000Z');
  assert.strictEqual(record.signupPublicId, 'current');
  assert.deepStrictEqual(record.signupSlots, []);
  assert.deepStrictEqual(record.signups, []);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(record, 'expiresAt'), false);

  const files = [
    '../miniprogram/pages/signup/signup.js',
    '../miniprogram/pages/parse/parse.js',
    '../miniprogram/pages/editor/editor.js'
  ].map((file) => fs.readFileSync(path.resolve(__dirname, file), 'utf8')).join('\n');
  assert.strictEqual(files.includes('?publicId='), false, '报名页入口不应携带 publicId');
  assert.ok(files.includes("path: '/pages/signup/signup'"), '分享路径应使用固定报名页');
}

/**
 * 方法是什么：测试报名页槽位模块视图。
 * 方法作用：确认宾客角色标签、即兴模块和备稿演讲者与 IE 的成对编号。
 * 为什么添加：报名接口保持扁平槽位后，页面分组和序号必须由稳定的视图模型保证。
 */
function testSignupSlotGroups() {
  const slots = [
    { id: 'guest', roleKey: 'guestReception', displayLabel: 'SAA (Guest)' },
    { id: 'topics-master', roleKey: 'tableTopicsMaster', displayLabel: 'Table Topics Master' },
    { id: 'topics-evaluator', roleKey: 'tableTopicsEvaluator', displayLabel: 'Table Topics Evaluator' },
    { id: 'speaker-a', roleKey: 'preparedSpeaker', blockId: 'a', displayLabel: 'Prepared Speaker' },
    { id: 'evaluator-a', roleKey: 'preparedEvaluator', blockId: 'a', displayLabel: 'IE' },
    { id: 'speaker-b', roleKey: 'preparedSpeaker', blockId: 'b', displayLabel: 'Prepared Speaker' },
    { id: 'evaluator-b', roleKey: 'preparedEvaluator', blockId: 'b', displayLabel: 'IE' }
  ];
  const data = signupView.decorateSignupData({ language: 'en', slots });
  assert.strictEqual(data.slots[0].isGuestRole, true);
  assert.deepStrictEqual(data.slotGroups.map((group) => group.title), ['', 'Table Topics', 'Prepared Speech 1', 'Prepared Speech 2']);
  assert.deepStrictEqual(data.slotGroups[1].slots.map((slot) => slot.roleKey), ['tableTopicsMaster', 'tableTopicsEvaluator']);
  assert.deepStrictEqual(data.slotGroups[2].slots.map((slot) => slot.displayLabel), ['Prepared Speaker 1', 'IE 1']);
  assert.deepStrictEqual(data.slotGroups[3].slots.map((slot) => slot.displayLabel), ['Prepared Speaker 2', 'IE 2']);

  const editorSlot = { id: 'role:nextMeetingHost', roleKey: 'nextMeetingHost', occupied: false };
  const editorOnlyPerson = { key: 'editor', roles: [{ slotId: editorSlot.id, label: '会议角色预定' }], attendanceOnly: false };
  const publicPerson = { key: 'public', roles: [{ slotId: 'guest', label: 'SAA (Guest)' }], attendanceOnly: false };
  const signupPage = signupView.decorateSignupData({
    language: 'zh',
    slots: [slots[0], editorSlot],
    people: [editorOnlyPerson, publicPerson],
    remainingRoles: 2,
    attendeeCount: 2
  });
  assert.strictEqual(signupPage.slots.length, 2, '编辑页仍需读取完整会议槽位');
  assert.deepStrictEqual(signupPage.slotGroups.flatMap((group) => group.slots.map((slot) => slot.id)), ['guest']);
  assert.strictEqual(signupPage.remainingRoles, 1);
  assert.deepStrictEqual(signupPage.people.map((person) => person.key), ['public']);
  assert.strictEqual(signupPage.attendeeCount, 1);
}

/**
 * 方法是什么：测试 PDF 函数超时配置命令。
 * 方法作用：确认默认只检查云端配置，显式应用时仅更新目标函数的运行限制。
 * 为什么添加：云函数的实际超时时间不能仅由本地部署清单证明。
 */
async function testPdfFunctionConfig() {
  const updates = [];
  const functions = {
    async getFunctionDetail(name) { assert.strictEqual(name, 'exportAgendaPdf'); return { Timeout: 3, MemorySize: 256 }; },
    async updateFunctionConfig(value) { updates.push(value); }
  };
  const originalLog = console.log;
  console.log = () => {};
  try {
    const preview = await pdfFunctionConfig.run({ envId: 'isolated-env', apply: false }, functions);
    assert.deepStrictEqual(preview.before, { timeout: 3, memorySize: 256 });
    assert.strictEqual(updates.length, 0);
    await pdfFunctionConfig.run({ envId: 'isolated-env', apply: true }, functions);
    assert.deepStrictEqual(updates, [{ name: 'exportAgendaPdf', timeout: 60, memorySize: 512 }]);
  } finally {
    console.log = originalLog;
  }
}

/**
 * 方法是什么：测试 PDF 生成能力。
 * 方法作用：用规则解析出的议程生成中文 PDF，并确认返回内容是 PDF 文件。
 * 为什么添加：导出 PDF 是核心交付物，测试可以提前发现字体、依赖或渲染器异常。
 */
async function testPdfRenderer(agenda) {
  const buffer = await pdfRenderer.renderAgendaPdf(agenda, 'zh', agendaUtil.createDefaultTemplate());
  assert.ok(buffer.length > 10000, 'PDF 文件大小异常');
  assert.strictEqual(buffer.slice(0, 4).toString(), '%PDF', '应生成 PDF 文件');
  const englishAgenda = agendaUtil.cloneJson(agenda);
  englishAgenda.meetingInfo.language = 'en';
  const englishBuffer = await pdfRenderer.renderAgendaPdf(englishAgenda, 'en', agendaUtil.createDefaultTemplate());
  assert.ok(englishBuffer.length > 10000, '英文 PDF 文件大小异常');
  assert.strictEqual(englishBuffer.slice(0, 4).toString(), '%PDF', '应生成英文 PDF 文件');
}

/**
 * 方法是什么：测试资料页随公共文案伸展。
 * 方法作用：验证长成就的末行被绘制，且后续干事表随内容下移。
 * 为什么添加：旧版固定高度曾截断成就末行并在短文案下留下空白。
 */
async function testPdfPublicContentHeight() {
  async function renderAndMeasure(achievements, officerCount) {
    const document = await PDFDocument.create();
    const font = await pdfRenderer.embedAgendaFont(document);
    const page = document.addPage([595.28, 841.89]);
    const drawText = page.drawText.bind(page);
    const drawRectangle = page.drawRectangle.bind(page);
    const labels = [];
    const rectangles = [];
    page.drawText = (value, options) => {
      labels.push({ value, y: options.y });
      return drawText(value, options);
    };
    page.drawRectangle = (options) => {
      rectangles.push(options);
      return drawRectangle(options);
    };
    document.addPage = () => page;
    const template = agendaUtil.createDefaultTemplate();
    template.page2.achievements = achievements;
    template.page2.officers = Array.from({ length: officerCount || 0 }, (_, index) => ({ role: `干事${index + 1}`, name: `会员${index + 1}` }));
    pdfRenderer.drawClubInfoPage(document, font, template, {});
    return { labels, frame: rectangles[rectangles.length - 1] };
  }
  const shortPage = await renderAndMeasure(['双语俱乐部']);
  const longItems = Array.from({ length: 12 }, (_, index) => `第${index + 1}项俱乐部成就`);
  const longPage = await renderAndMeasure(longItems, 7);
  const drawn = longPage.labels.map((item) => item.value).join('');
  longItems.forEach((item) => assert.ok(drawn.includes(item), `${item} 应完整绘制`));
  const officerY = (labels) => labels.find((item) => item.value === '俱乐部干事 Club Officer Team').y;
  assert.ok(officerY(longPage.labels) < officerY(shortPage.labels), '干事表应随公共文案下移');
  assert.ok(longPage.frame.y >= 26, '资料页底框应留在页面安全边距内');
}

/**
 * 方法是什么：测试使命介绍旧模板升级。
 * 方法作用：替换旧默认文案，同时保留管理员自行填写的使命介绍。
 * 为什么添加：数据库已保存的模板不能只靠修改代码默认值更新。
 */
function testMissionCopyMigration() {
  const legacyEn = 'Toastmasters International (TI) is a nonprofit educational organization that operates clubs worldwide for the purpose of helping members improve communication and leadership skills and gain confidence and friendship through participation and practice.';
  const legacyZh = '国际演讲会的使命是提供积极的互助成长环境，让成员从中有效地训练沟通技巧和领导力技巧，从而增强自信，收获友谊，实现个人成长。';
  const stored = agendaUtil.createDefaultTemplate();
  stored.locales.zh.fixedContent.missionEn = legacyEn;
  stored.locales.zh.fixedContent.missionZh = legacyZh;
  const normalized = common.agendaModel.normalizeTemplate(stored);
  assert.strictEqual(normalized.locales.zh.fixedContent.missionZh, '演讲会的使命是提供积极的互助成长环境，让成员从中有效地训练沟通技巧和领导力技巧，从而增强自信，收获友谊，实现个人成长。');
  assert.ok(normalized.locales.zh.fixedContent.missionEn.startsWith('The mission of Toastmasters'));
  stored.locales.zh.fixedContent.missionEn = 'Custom club mission';
  assert.strictEqual(agendaUtil.normalizeTemplate(stored).locales.zh.fixedContent.missionEn, 'Custom club mission');
}

/**
 * 方法是什么：测试 PDF 议程区域的分隔线绘制规则。
 * 方法作用：确认表头和数据行只保留俱乐部右边界，并在每个大模块上下绘制横线。
 * 为什么添加：导出样式要求移除四个内部竖线及小模块之间的横线。
 */
function testPdfAgendaLineStyle() {
  assert.deepStrictEqual(pdfRenderer.resolveSidebarWinners(agendaUtil.resolveTemplateLocale(agendaUtil.createDefaultTemplate(), 'zh'), {
    bestAwards: { preparedSpeech: '备稿甲', tableTopics: '即兴乙', role: '角色丙', evaluator: '点评丁' }
  }).map((winner) => winner.value), ['角色丙', '即兴乙', '备稿甲', '点评丁'], '右侧最佳名单应读取当前议程最佳模块');
  assert.strictEqual(pdfRenderer.formatPersonName({
    memberId: 'member-1',
    displayNameZh: '示例秘书',
    educationAwards: 'DTM',
    educationProgress: 'PM2',
    pathNameZh: '精通演讲',
    officerTitleZh: '<<秘书长>>'
  }, 'zh'), '示例秘书(DTM)<秘书长>');
  assert.strictEqual(pdfRenderer.formatPersonName({ displayNameZh: '外部来宾' }, 'zh'), '外部来宾');
  assert.strictEqual(pdfRenderer.formatPersonName({ memberId: 'member-2', displayNameEn: 'Sienna Chen', educationAwards: '(PM2)' }, 'en'), 'Sienna Chen(PM2)');
  const signInPeople = { persons: [
    { displayNameEn: 'Sienna Chen', clubEn: 'Bilingual &' },
    { displayNameEn: '& Britta', clubEn: '& Bilingual' }
  ] };
  assert.strictEqual(pdfRenderer.getRowPersonName(signInPeople, 'en'), 'Sienna Chen & Britta');
  assert.strictEqual(pdfRenderer.getRowClub(signInPeople, 'en'), 'Bilingual & Bilingual');
  const centeredText = [];
  const metricFont = {
    widthOfTextAtSize(text, size) { return String(text).length * size; },
    heightAtSize(size, options) { return size * (options && options.descender === false ? 0.683 : 0.9); }
  };
  pdfRenderer.drawText({ drawText(text, options) { centeredText.push(options); } }, metricFont, 'Centered', 0, 0, { width: 100, height: 10, fontSize: 7.2, verticalAlign: 'middle' });
  const glyphBottom = centeredText[0].y - (metricFont.heightAtSize(7.2) - metricFont.heightAtSize(7.2, { descender: false }));
  const glyphTop = centeredText[0].y + metricFont.heightAtSize(7.2, { descender: false });
  assert.ok(Math.abs((pdfRenderer.topY(0, 0) - glyphTop) - (glyphBottom - pdfRenderer.topY(0, 10))) < 0.001, '文本可见高度应在单元格垂直居中');
  const rectangles = [];
  const lines = [];
  const texts = [];
  const page = {
    drawRectangle(options) { rectangles.push(options); },
    drawLine(options) { lines.push(options); },
    drawText(text, options) { texts.push({ text, options }); }
  };
  const font = {
    widthOfTextAtSize(text, size) { return String(text).length * size; }
  };
  const table = pdfRenderer.drawAgendaHeader(page, font, 100, 'zh');
  assert.deepStrictEqual(table.widths, [26, 140, 68, 115, 71], '人员列应加宽并使用统一字号显示完整会员格式');
  assert.strictEqual(rectangles.length, 5);
  assert.ok(rectangles.every((rectangle) => rectangle.borderWidth === 0), '议程表头应由独立线条绘制边界');
  assert.strictEqual(lines.filter((line) => line.start.x === line.end.x).length, 1, '议程表头只应绘制俱乐部右边界');
  assert.strictEqual(lines.filter((line) => line.start.y === line.end.y).length, 1, '议程表头应绘制一条浅色底线');

  rectangles.length = 0;
  lines.length = 0;
  pdfRenderer.drawAgendaRow(page, font, { id: 'opening', titleZh: '开场白', pdfSectionStart: true }, table, 111, 'zh');
  assert.ok(rectangles.every((rectangle) => rectangle.borderWidth === 0), '大模块行不应绘制单元格边框');
  assert.strictEqual(lines.filter((line) => line.start.x === line.end.x).length, 1, '大模块行只应绘制俱乐部右边界');
  assert.strictEqual(lines.filter((line) => line.start.y === line.end.y).length, 2, '大模块行上下都应绘制横线');

  rectangles.length = 0;
  lines.length = 0;
  pdfRenderer.drawAgendaRow(page, font, { id: 'icebreaker', titleZh: '破冰', pdfSectionStart: false }, table, 121, 'zh');
  assert.ok(rectangles.every((rectangle) => rectangle.borderWidth === 0), '小模块行不应绘制单元格边框');
  assert.ok(rectangles.every((rectangle) => rectangle.color === undefined), '普通内容行不应显示背景色');
  assert.strictEqual(lines.filter((line) => line.start.x === line.end.x).length, 1, '小模块行只应绘制俱乐部右边界');
  assert.strictEqual(lines.filter((line) => line.start.y === line.end.y).length, 0, '小模块之间不应绘制横线');

  rectangles.length = 0;
  lines.length = 0;
  pdfRenderer.drawAgendaRow(page, font, { id: 'tableTopics', titleZh: '即兴演讲环节', pdfSectionStart: true }, table, 126, 'zh');
  assert.strictEqual(rectangles.filter((rectangle) => rectangle.color !== undefined).length, 0, '即兴演讲环节应保持白色背景');

  rectangles.length = 0;
  lines.length = 0;
  pdfRenderer.drawAgendaRow(page, font, { id: 'topicNote', type: 'note', titleZh: '给每位演讲者一个不同的主题' }, table, 127, 'zh');
  assert.strictEqual(rectangles.filter((rectangle) => rectangle.color !== undefined).length, 5, '即兴演讲说明整行应显示灰色背景');

  rectangles.length = 0;
  lines.length = 0;
  pdfRenderer.drawAgendaRow(page, font, { id: 'preparedSpeech', type: 'group', titleZh: '有准备的演讲环节', pdfSectionStart: true }, table, 128, 'zh');
  const preparedSectionLines = lines.filter((line) => line.start.y === line.end.y);
  assert.strictEqual(preparedSectionLines.length, 2, '有准备的演讲环节上下都应绘制横线');
  assert.strictEqual(preparedSectionLines[1].thickness, 0.25, '有准备的演讲环节下方线条应与其他行一致');

  rectangles.length = 0;
  lines.length = 0;
  pdfRenderer.drawAgendaRow(page, font, { id: 'prepared-1', type: 'preparedSpeechBlock', titleZh: '备稿演讲标题', pathway: {} }, table, 128, 'zh', 30);
  assert.strictEqual(rectangles.filter((rectangle) => rectangle.color !== undefined).length, 1, '备稿演讲只应在标题区域显示灰色背景');
  assert.strictEqual(rectangles.find((rectangle) => rectangle.color !== undefined).height, 10.6, '备稿演讲标题背景应向上覆盖潜在分隔线');
  assert.strictEqual(lines.filter((line) => line.start.y === line.end.y).length, 0, '备稿演讲标题上方不应绘制横线');

  rectangles.length = 0;
  lines.length = 0;
  texts.length = 0;
  pdfRenderer.drawAgendaRow(page, font, { id: 'workshop-topic', type: 'workshopTopic', topic: '工作坊主题' }, table, 128, 'zh', 11);
  const workshopBackground = rectangles.find((rectangle) => rectangle.color !== undefined);
  assert.ok(workshopBackground, '工作坊主题应显示整行灰色背景');
  assert.strictEqual(workshopBackground.width, table.widths.reduce((sum, width) => sum + width, 0), '工作坊主题应横跨全部五列');
  assert.deepStrictEqual(workshopBackground.color, pdfRenderer.hexToRgb('#d8d8d8'), '工作坊主题应使用备稿标题同款灰色');
  assert.strictEqual(texts[0].options.x, table.x + table.widths[0] + 2.5, '工作坊主题文字应与第二列左边缘对齐');

  const shortObjective = { id: 'prepared-short', type: 'preparedSpeechBlock', titleEn: 'A short speech', pathway: { fullLabelEn: 'Level 1', objectiveEn: 'Practice vocal variety.' } };
  const longObjective = { id: 'prepared-long', type: 'preparedSpeechBlock', titleEn: 'A long speech', pathway: { fullLabelEn: 'Level 2', objectiveEn: 'Learn to write humorous stories and use them in your speeches to enhance the humor of your presentations.' } };
  assert.strictEqual(pdfRenderer.getAgendaRowHeight(shortObjective, 'en', font), 30);
  assert.ok(pdfRenderer.getAgendaRowHeight(longObjective, 'en', font) > 30);
  rectangles.length = 0;
  texts.length = 0;
  pdfRenderer.drawAgendaRow(page, font, shortObjective, table, 128, 'en');
  const projectText = texts.find((item) => item.text === 'Level 1');
  const objectiveText = texts.find((item) => item.text === 'Practice vocal variety.');
  assert.strictEqual(projectText.options.size, 7.2);
  assert.strictEqual(objectiveText.options.size, 7.2);
  assert.ok(objectiveText.options.x >= table.x + table.widths[0]);
  assert.strictEqual(pdfRenderer.getAgendaRowHeight(shortObjective, 'en', font) - 20, 10, '单行描述应与普通流程行等高');
  const wideObjective = { id: 'prepared-wide', type: 'preparedSpeechBlock', titleEn: 'Wide', pathway: { fullLabelEn: 'Level 1', objectiveEn: 'x'.repeat(48) } };
  texts.length = 0;
  pdfRenderer.drawAgendaRow(page, font, wideObjective, table, 128, 'en');
  assert.ok(texts.some((item) => item.text === wideObjective.pathway.objectiveEn), '描述应使用除时间外四列的完整宽度');
  texts.length = 0;
  pdfRenderer.drawAgendaRow(page, font, longObjective, table, 128, 'en');
  const longLines = texts.filter((item) => item.text.startsWith('Learn to write') || item.text.includes('presentations.'));
  assert.ok(longLines.length >= 2, '长描述应换行且完整绘制');

  rectangles.length = 0;
  lines.length = 0;
  pdfRenderer.drawAgendaRow(page, font, { id: 'prepared-1', type: 'preparedSpeechBlock', titleZh: '备稿演讲标题', pathway: {}, firstPreparedSpeech: true }, table, 128, 'zh', 30);
  const firstPreparedTopLine = lines.find((line) => line.start.x === table.x
    && line.end.x === table.x + table.widths.reduce((sum, width) => sum + width, 0)
    && line.start.y === pdfRenderer.topY(128, 0)
    && line.end.y === pdfRenderer.topY(128, 0)
    && line.thickness === 0.25);
  assert.ok(firstPreparedTopLine, '第一篇备稿上方必须按普通线宽重画分组底线');

  rectangles.length = 0;
  lines.length = 0;
  pdfRenderer.drawAgendaRow(page, font, { id: 'end', titleZh: '会议结束', pdfSectionStart: false }, table, 131, 'zh');
  assert.strictEqual(lines.filter((line) => line.start.x === line.end.x).length, 1, '会议结束行应保留俱乐部右边界');
  assert.strictEqual(lines.filter((line) => line.start.y === line.end.y).length, 1, '会议结束下方应绘制底线');
}

/**
 * 方法是什么：测试 PDF 第一页页眉外边框。
 * 方法作用：确认页眉线框与页面边距和议程表顶部精确对齐。
 * 为什么添加：顶部品牌信息区必须显示截图红框所示的完整外边界。
 */
function testPdfHeaderFrame() {
  const rectangles = [];
  pdfRenderer.drawFirstPageHeaderFrame({
    drawRectangle(options) { rectangles.push(options); }
  }, 195);
  assert.strictEqual(rectangles.length, 1);
  assert.strictEqual(rectangles[0].x, 26);
  assert.strictEqual(rectangles[0].width, 595.28 - 52);
  assert.strictEqual(rectangles[0].height, 175);
  assert.strictEqual(rectangles[0].borderWidth, 0.6);
}

/**
 * 方法是什么：测试 PDF 字体文件优先级。
 * 方法作用：确认缺少汉仪书宋二KW文件时仍能回退到项目内置中文字体。
 * 为什么添加：云函数必须在字体文件尚未提供时继续稳定导出 PDF。
 */
function testPdfFontFallback() {
  assert.ok(pdfRenderer.resolveFontPath().endsWith('NotoSerifSC-Medium.ttf'));
}

function testEnglishRoleLabels() {
  assert.strictEqual(pdfRenderer.getLocalizedRoleTitle({ id: 'preparation', titleZh: '会议筹备' }, 'en'), 'Meeting Manager');
  assert.strictEqual(pdfRenderer.getLocalizedRoleTitle({ id: 'signIn', titleZh: '签到' }, 'en'), 'Sign In &Welcome Guests');
  assert.strictEqual(pdfRenderer.getLocalizedRoleTitle({ id: 'venueIntroduction', titleZh: '会场秩序介绍' }, 'en'), 'Call Meeting Order');
  assert.strictEqual(pdfRenderer.getLocalizedRoleTitle({ id: 'opening', titleZh: '开场白' }, 'en'), 'Opening Remark');
  assert.strictEqual(pdfRenderer.getLocalizedRoleTitle({ roleKey: 'timer', titleZh: '时间官' }, 'zh'), '时间官');
  const template = agendaUtil.createDefaultTemplate();
  assert.strictEqual(template.agendaRules.find((rule) => rule.id === 'preparation').titleEn, 'Meeting Manager');
  assert.deepStrictEqual(template.locales.en.timerRules[0], ['Timer Signals', 'Green Card', 'Yellow Card', 'Red Card', 'Applause']);
}

function testMembershipRolesAndSearch() {
  assert.strictEqual(membershipRoleMigration.roleForName('super_admin'), 'super_admin');
  assert.strictEqual(membershipRoleMigration.roleForName('admin'), 'admin');
  assert.strictEqual(membershipRoleMigration.roleForName('meeting_manager'), 'meeting_manager');
  assert.strictEqual(adminMemberships.buildMemberPayload({ nameZh: '会议经理', role: 'meeting_manager' }).role, 'meeting_manager');
  assert.strictEqual(membershipRoleMigration.roleForName('unknown'), 'member');
  assert.strictEqual(adminMemberships.buildMemberPayload({ nameZh: '新会员' }).role, 'member');
  assert.throws(() => adminMemberships.buildMemberPayload({ nameZh: '错误角色', role: 'owner' }), /会员角色无效/);
  assert.strictEqual(adminMemberships.hasAuthorizedPersonalInfo({ nameZh: '新会员' }), false);
  assert.strictEqual(adminMemberships.hasAuthorizedPersonalInfo({ phone: '00000000000' }), true);
  const members = [
    { _id: '1', nameZh: '示例甲', nameEn: 'Member A', nickName: '甲' },
    { _id: '2', nameZh: '示例乙', nameEn: 'Member B', nickName: '乙' }
  ];
  assert.deepStrictEqual(memberSearch.filterMembers(members, 'MEMBER A').map((item) => item._id), ['1']);
  assert.deepStrictEqual(memberSearch.filterMembers(members.map((member) => ({ member })), '乙').map((item) => item._id), ['2']);
  assert.strictEqual(memberSearch.filterMembers(members, '').length, 2);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(lookupOptions.sanitizeMember({ _id: '1', openid: 'secret-openid' }), 'openid'), false);
  const now = new Date('2026-08-15T00:00:00.000Z');
  assert.doesNotThrow(() => membershipInvites.assertInviteUsable({ status: 'pending', expiresAt: '2026-08-16T00:00:00.000Z' }, now));
  assert.throws(() => membershipInvites.assertInviteUsable({ status: 'used', expiresAt: '2026-08-16T00:00:00.000Z' }, now), /邀请已使用/);
  assert.throws(() => membershipInvites.assertInviteUsable({ status: 'pending', expiresAt: '2026-08-14T00:00:00.000Z' }, now), /邀请已过期/);
}

/**
 * 方法是什么：测试 PDF 可选云端素材下载降级。
 * 方法作用：确认失效模板图片或二维码不会中断整份 PDF 生成。
 * 为什么添加：历史 cloud fileID 可能已失效，预览应继续使用默认素材。
 */
async function testPdfAssetDownloadFallback() {
  const template = { assets: { logo: 'cloud://missing-logo' } };
  const agenda = { assets: { meetingGroupQr: 'cloud://missing-qr' } };
  await assert.rejects(exportAgendaPdf.hydrateAssetBuffers(template, agenda, async function downloadFile() {
    throw new Error('downloadFile:fail undefined');
  }), /图片.*读取失败/);
  await exportAgendaPdf.hydrateAssetBuffers(template, agenda, async function downloadFile() {
    return { fileContent: Buffer.from('image-data') };
  });
  assert.strictEqual(template.assetBuffers.logo, Buffer.from('image-data').toString('base64'));
  assert.strictEqual(agenda.assetBuffers.meetingGroupQr, Buffer.from('image-data').toString('base64'));
}

/**
 * 方法是什么：测试会议内嵌报名记录模型。
 * 方法作用：确认旧报名文档可以转成 meetings.signups 条目且不保留集合字段。
 * 为什么添加：报名数据必须只存储在会议聚合中，不能继续依赖独立报名集合。
 */
function testEmbeddedSignupRecords() {
  const normalized = signupService.normalizeSignups([{ _id: 'legacy-1', agendaId: 'current', claimId: 'claim-1', slotId: 'role:timer', openid: 'openid-1' }]);
  assert.deepStrictEqual(normalized, [{ id: 'legacy-1', slotId: 'role:timer', openid: 'openid-1' }]);
  const record = signupService.buildSignupRecord({ personType: 'guest', name: '匿名来宾' }, { id: 'signup-1', openid: 'openid-1', now: '2026-09-29T00:00:00.000Z' });
  assert.strictEqual(record.id, 'signup-1');
  assert.strictEqual(record.slotId, '');
  assert.strictEqual(record.createdAt, record.updatedAt);
  const restored = signupService.getMeetingSignups({ signupSlots: [{ id: 'role:timer', label: '时间官', occupied: true, signupId: 'legacy-slot-1', signupOpenid: 'openid-1', person: { rawName: '匿名会员', clubZh: '示例俱乐部' } }] });
  assert.strictEqual(restored[0].id, 'legacy-slot-1');
  assert.strictEqual(restored[0].slotId, 'role:timer');
  const migrated = embeddedSignupMigration.sanitizeSignup({ _id: 'legacy-2', agendaId: 'current', claimId: 'claim-2', slotId: 'role:timer', name: '匿名会员' });
  assert.deepStrictEqual(migrated, { id: 'legacy-2', slotId: 'role:timer', name: '匿名会员' });
  assert.deepStrictEqual(embeddedSignupMigration.mergeSignups([Object.assign({}, migrated, { name: '会议内记录' })], [migrated]), [Object.assign({}, migrated, { name: '会议内记录' })]);
}

/**
 * 方法是什么：测试隔离库数据清洗和会议版本控制。
 * 方法作用：确认新库只保留白名单字段，并拒绝旧快照覆盖新数据。
 * 为什么添加：数据库迁移和编辑/报名一致性是本次重构的核心风险。
 */
function testIsolatedDatabaseModel() {
  const config = { clubId: 'test-club' };
  const member = isolatedMigration.sanitizeRecord('memberships', { _id: 'm1', nameZh: '匿名会员', rawRow: ['secret'], openid: 'openid-value' }, config);
  assert.strictEqual(member.clubId, 'test-club');
  assert.strictEqual(member.nameZh, '匿名会员');
  assert.strictEqual(Object.prototype.hasOwnProperty.call(member, 'rawRow'), false);
  assert.strictEqual(member.openid, 'openid-value');
  const bindings = isolatedMigration.buildIdentityBindings([member]);
  assert.strictEqual(bindings.length, 1);
  assert.strictEqual(bindings[0].memberId, 'm1');
  assert.throws(() => isolatedMigration.buildIdentityBindings([
    { _id: 'm1', openid: 'duplicate-openid' },
    { _id: 'm2', openid: 'duplicate-openid' }
  ]), /重复 OpenID/);
  assert.strictEqual(clubIdMigration.needsMigration('default-club', 1), true);
  assert.strictEqual(clubIdMigration.needsMigration('1', 1), true);
  assert.strictEqual(clubIdMigration.needsMigration(1, 1), false);
  assert.deepStrictEqual(cloudFunctionEnvironment.REQUIRED_VARIABLES, { DB_COLLECTION_PREFIX: 'app_', DEFAULT_CLUB_ID: '1' });
  assert.deepStrictEqual(cloudFunctionEnvironment.variablesToObject({ Variables: [{ Key: 'EXISTING_KEY', Value: 'kept' }] }), { EXISTING_KEY: 'kept' });
  assert.throws(() => common.meetingService.assertVersion(1, 2), /刷新后重试/);
  assert.doesNotThrow(() => common.meetingService.assertVersion(2, 2));
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/isolated-schema.json'), 'utf8'));
  assert.deepStrictEqual(schema.environmentNamespaces, { development: 'app_', production: 'app_' });
  assert.ok(schema.collections.meetings.fields.includes('signupVersion'));
  assert.ok(schema.collections.meetings.fields.includes('signups'));
  assert.strictEqual(Object.prototype.hasOwnProperty.call(schema.collections, 'meeting_signups'), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(schema.collections, 'meeting_signup_claims'), false);
  assert.ok(schema.collections.roles.fields.includes('code'));
  assert.ok(schema.collections.pdf_exports.fields.includes('fileID'));
}

/**
 * 方法是什么：测试会员高级筛选。
 * 方法作用：覆盖默认状态、日期闭区间、文本、布尔和角色组合条件。
 * 为什么添加：筛选弹窗的多个条件必须稳定使用 AND 关系且保持原顺序。
 */
function testMemberFilters() {
  const records = [
    { _id: '1', nameZh: '甲', joinedAt: '2020-01-01', birthday: '1990-05-01', pathNameZh: '动态领导', educationProgress: 'L2', competitionEligible: true, isMentor: true, mentorName: '导师甲', officerTitleZh: '会长', role: 'admin', status: 'active' },
    { _id: '2', nameZh: '乙', joinedAt: '2022-06-15', birthday: '1995-08-10', pathNameZh: '精通演讲', educationProgress: 'L1', competitionEligible: false, isMentor: false, role: 'member', status: 'history' },
    { _id: '3', nameZh: '丙', joinedAt: '', birthday: '无效日期', role: 'member', status: 'active' }
  ];
  assert.deepStrictEqual(memberFilter.filterMembers(records, '', { status: 'active' }).map((item) => item._id), ['1', '3']);
  assert.deepStrictEqual(memberFilter.filterMembers(records, '', { status: '', joinedAtStart: '2020-01-01', joinedAtEnd: '2022-06-15' }).map((item) => item._id), ['1', '2']);
  assert.deepStrictEqual(memberFilter.filterMembers(records, '', { status: '', birthdayMonth: '05' }).map((item) => item._id), ['1']);
  assert.deepStrictEqual(memberFilter.filterMembers(records, '', { status: 'active', competitionEligible: 'true', isMentor: 'true', role: 'admin', pathNameZh: '领导' }).map((item) => item._id), ['1']);
}

/**
 * 方法是什么：测试会员列表在会人数统计。
 * 方法作用：验证人数来自数据库计数而不是最多 100 条的当前页。
 * 为什么添加：会员超过单页上限时列表仍需显示准确总数。
 */
async function testActiveMembershipTotal() {
  const original = {
    initCloud: membershipCommon.initCloud,
    setRequestContext: membershipCommon.setRequestContext,
    getDb: membershipCommon.getDb,
    assertClubAccess: membershipCommon.assertClubAccess,
    listCollection: membershipCommon.listCollection,
    getCollection: membershipCommon.getCollection,
    getConfig: membershipCommon.config.getConfig
  };
  try {
    membershipCommon.initCloud = () => {};
    membershipCommon.setRequestContext = () => {};
    membershipCommon.getDb = () => ({});
    membershipCommon.assertClubAccess = async () => {};
    membershipCommon.config.getConfig = () => ({ clubId: 'club-1' });
    membershipCommon.listCollection = async () => ({ list: Array.from({ length: 100 }, (_, index) => ({ _id: String(index) })), total: 150 });
    membershipCommon.getCollection = (name) => {
      assert.strictEqual(name, 'memberships');
      return { where(query) {
        assert.deepStrictEqual(query, { clubId: 'club-1', status: 'active' });
        return { count: async () => ({ total: 137 }) };
      } };
    };
    const result = await adminMemberships.main({ action: 'list', pageSize: 100 });
    assert.strictEqual(result.ok, true, JSON.stringify(result));
    assert.strictEqual(result.data.list.length, 100);
    assert.strictEqual(result.data.activeTotal, 137);
  } finally {
    membershipCommon.initCloud = original.initCloud;
    membershipCommon.setRequestContext = original.setRequestContext;
    membershipCommon.getDb = original.getDb;
    membershipCommon.assertClubAccess = original.assertClubAccess;
    membershipCommon.listCollection = original.listCollection;
    membershipCommon.getCollection = original.getCollection;
    membershipCommon.config.getConfig = original.getConfig;
  }
}

/**
 * 方法是什么：测试会员列表对旧版云函数的计数兼容。
 * 方法作用：确认缺少 activeTotal 时通过在会状态查询获得完整总数。
 * 为什么添加：云函数尚未部署新字段时页面不能把会员人数错误显示为零。
 */
async function testMemberListCountFallback() {
  const pagePath = require.resolve('../miniprogram/pages/members/list/list');
  const pageCloud = require('../miniprogram/utils/cloud');
  const previousGetApp = global.getApp;
  const previousPage = global.Page;
  const previousCallCloud = pageCloud.callCloud;
  let definition;
  try {
    global.getApp = () => ({});
    global.Page = (value) => { definition = value; };
    delete require.cache[pagePath];
    require(pagePath);
    const page = Object.assign(Object.create(definition), {
      data: Object.assign({}, definition.data),
      setData(changes) { Object.assign(this.data, changes); }
    });
    const calls = [];
    pageCloud.callCloud = async (name, params) => {
      assert.strictEqual(name, 'adminMemberships');
      calls.push(params);
      if (params.where) return { list: [{ _id: 'active-1' }], total: 137 };
      return { list: Array.from({ length: 100 }, (_, index) => ({ _id: String(index), status: 'active' })), total: 150 };
    };
    await page.loadRecords();
    assert.strictEqual(page.data.activeTotal, 137);
    assert.deepStrictEqual(calls[1], { action: 'list', pageSize: 1, where: { status: 'active' } });
    page.handleKeywordInput({ detail: { value: 'absent' } });
    assert.strictEqual(page.data.activeTotal, 137, '本地搜索不应改变在会总数');

    calls.length = 0;
    pageCloud.callCloud = async (name, params) => {
      calls.push(params);
      return { list: [], total: 150, activeTotal: 137 };
    };
    await page.loadRecords();
    assert.strictEqual(page.data.activeTotal, 137);
    assert.strictEqual(calls.length, 1, '新版云函数无需再次查询计数');
  } finally {
    pageCloud.callCloud = previousCallCloud;
    if (previousGetApp === undefined) delete global.getApp; else global.getApp = previousGetApp;
    if (previousPage === undefined) delete global.Page; else global.Page = previousPage;
    delete require.cache[pagePath];
  }
}

/**
 * 方法是什么：测试会员退会更新载荷。
 * 方法作用：确认退会只把状态改为 history 并写入更新时间。
 * 为什么添加：退会不能误删会员数据或清除身份绑定。
 */
async function testRetireMember() {
  let updatePayload = null;
  const db = { collection() { return { doc() { return { async update(payload) { updatePayload = payload; } }; } }; } };
  const result = await adminMemberships.retireMember(db, 'member-1');
  assert.strictEqual(result.status, 'history');
  assert.deepStrictEqual(Object.keys(updatePayload.data).sort(), ['status', 'updatedAt']);
  assert.strictEqual(updatePayload.data.status, 'history');
}

/**
 * 方法是什么：测试超长议程 PDF 单页压缩。
 * 方法作用：用八个备稿块验证议程留在第一页，最终资料页仍固定为第二页。
 * 为什么添加：长流程需要下移计时规则并压缩，而不能把会议结束拆到议程续页。
 */
async function testPdfOverflow() {
  const template = agendaUtil.createDefaultTemplate();
  const preparedSpeeches = Array.from({ length: 8 }, function createSpeech(_, index) {
    return {
      id: `overflow-${index}`,
      titleZh: `超长备稿演讲 ${index + 1}`,
      duration: 7,
      speaker: { rawName: `演讲者${index + 1}` },
      evaluator: { rawName: `点评者${index + 1}` },
      pathway: { fullLabelZh: 'L2P1 了解你的沟通风格', objectiveZh: '这是用于验证自动分页的较长项目目标描述，建议演讲时间为5-7分钟。' }
    };
  });
  const agenda = agendaUtil.createAgendaFromFacts({ preparedSpeeches }, template);
  const buffer = await pdfRenderer.renderAgendaPdf(agenda, 'zh', template);
  const document = await PDFDocument.load(buffer);
  assert.strictEqual(document.getPageCount(), 2, '超长议程应压缩在第一页并只保留固定资料页');
  const shortLayout = pdfRenderer.calculateAgendaPageLayout([100], 1, 3, 208);
  assert.strictEqual(shortLayout.agendaBottom, 697, '短议程应保持默认底部位置');
  assert.strictEqual(shortLayout.timerTitleY, 711, '短议程计时规则应保持默认位置');
  assert.strictEqual(shortLayout.layoutScale, 1, '短议程不应缩小字号和行高');
  const expandedLayout = pdfRenderer.calculateAgendaPageLayout([500], 1, 3, 208);
  assert.ok(expandedLayout.agendaBottom > 697, '较长议程应优先向下扩展');
  assert.strictEqual(expandedLayout.layoutScale, 1, '页面仍有空间时不应压缩');
  const compressedLayout = pdfRenderer.calculateAgendaPageLayout([800], 1, 3, 208);
  assert.ok(compressedLayout.layoutScale < 1, '超长议程应统一压缩');
  assert.ok(compressedLayout.frameBottom <= 841.89 - 26 + 0.01, '动态外框不得越过页面安全边距');
}

/**
 * 方法是什么：运行全部测试。
 * 方法作用：依次执行种子数据、姓名匹配和规则解析测试。
 * 为什么添加：提供一个不依赖微信开发者工具的本地验证入口。
 */
async function main() {
  testWorkbookData();
  testNameMatching();
  const agenda = testRuleParser();
  testAgendaModel();
  testPreparedSpeechRules();
  testPathwayEditingAndSearch();
  testAgendaPersonDefaultsAndOfficerSync();
  testSignupRoleSlots();
  testSignupProfiles();
  testPrivateRoleContacts();
  testSignupDisplayFields();
  testSignupFeeUsesTemplateContent();
  testSignupAggregationKeys();
  testAgendaPreviewValidation();
  testTemplateAndLegacyUpgrade();
  testMissionCopyMigration();
  testLocalizedTemplateAndAnchors();
  testDynamicAgendaModules();
  testEnglishAgendaCompatibility();
  testMeetingLanguageDetection();
  testEmptyRolePlaceholders();
  testCollectionMissingError();
  testPdfExportFileName();
  testMemberOptionsAndAgendaPayload();
  testPublicMeetingSummary();
  testSingletonAgendaAndSignupRoute();
  testSignupSlotGroups();
  await testPdfFunctionConfig();
  testPdfAgendaLineStyle();
  testPdfHeaderFrame();
  testPdfFontFallback();
  testEnglishRoleLabels();
  testMembershipRolesAndSearch();
  testIsolatedDatabaseModel();
  testMemberFilters();
  await testActiveMembershipTotal();
  await testMemberListCountFallback();
  await testExportRecordCollectionInitialization();
  await testRetireMember();
  await testPdfRenderer(agenda);
  await testPdfPublicContentHeight();
  await testPdfOverflow();
  await testPdfPreviewFileHandling();
  await testEditorSaveAndPreviewWorkflow();
  await testEditorPreviewWaitsForUploadedImage();
  await testPdfAssetDownloadFallback();
  testEmbeddedSignupRecords();
  console.log('核心测试通过。');
}

/**
 * 方法是什么：处理测试运行中的异常。
 * 方法作用：打印错误并以非零状态码结束进程。
 * 为什么添加：异步 PDF 测试失败时需要让 CI 或本地命令明确失败。
 */
function handleTestError(error) {
  console.error(error);
  process.exit(1);
}

main().catch(handleTestError);
