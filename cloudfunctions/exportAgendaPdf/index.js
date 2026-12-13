const common = require('agenda-common');

/**
 * 方法是什么：根据 ID 查询议程记录。
 * 方法作用：从 `agendas` 集合读取用户要导出的议程。
 * 为什么添加：PDF 导出必须以服务器保存的数据为准，避免前端临时数据和数据库不一致。
 */
async function loadAgenda() {
  const db = common.getDb();
  const res = await common.getCollection('agendas').doc(common.CURRENT_AGENDA_ID).get();
  if (!res.data) {
    return null;
  }
  return res.data.agenda
    ? Object.assign({}, res.data.agenda, { _id: res.data._id, ownerOpenid: res.data.ownerOpenid })
    : res.data;
}

/**
 * 方法是什么：上传 PDF Buffer 到云存储。
 * 方法作用：把生成的 PDF 存到 `agenda-pdfs/` 路径并返回 fileID。
 * 为什么添加：小程序预览和分享 PDF 都需要先把文件保存到云存储。
 */
function buildPdfCloudPath(fileName, timestamp) {
  return `agenda-pdfs/${timestamp === undefined ? Date.now() : Number(timestamp)}-${fileName}`;
}

async function uploadPdf(buffer, fileName, timestamp) {
  const cloud = common.initCloud();
  const cloudPath = buildPdfCloudPath(fileName, timestamp);
  const res = await cloud.uploadFile({ cloudPath, fileContent: buffer });
  if (!res || !res.fileID) {
    throw Object.assign(new Error('PDF 上传失败，未返回云文件标识'), { code: 'PDF_UPLOAD_FAILED' });
  }
  return res.fileID;
}

/**
 * 方法是什么：生成议程 PDF 的固定文件名。
 * 方法作用：按北京时间把生成日期格式化为 `Bilingual-Aganda-YYYYMMDD.pdf`。
 * 为什么添加：云存储和手机文档页必须显示同一个可识别文件名，不能使用随机时间戳。
 */
function buildPdfFileName(timestamp) {
  const chinaTime = new Date((timestamp === undefined ? Date.now() : Number(timestamp)) + 8 * 60 * 60 * 1000);
  const date = chinaTime.toISOString().slice(0, 10).replace(/-/g, '');
  return `Bilingual-Aganda-${date}.pdf`;
}

/**
 * 方法是什么：记录 PDF 导出历史。
 * 方法作用：把 agendaId、语言、fileID 和导出人写入 `pdf_exports`。
 * 为什么添加：历史议程页需要展示最近导出的文件，也方便后续审计和重新下载。
 */
async function saveExportRecord(agendaId, language, fileID, openid, ensureCollectionValue, waitValue) {
  const ensureCollection = ensureCollectionValue || common.ensureCollection;
  const wait = waitValue || ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  let collection;
  try {
    collection = await ensureCollection('pdf_exports');
  } catch (error) {
    if (common.isCollectionMissingError(error)) {
      console.warn('pdf_exports collection is not ready; export history was skipped');
      return '';
    }
    throw error;
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const res = await collection.add({
        data: {
          agendaId,
          language,
          fileID,
          ownerOpenid: openid,
          createdAt: common.nowIso(),
          updatedAt: common.nowIso()
        }
      });
      return res._id;
    } catch (error) {
      if (!common.isCollectionMissingError(error)) {
        throw error;
      }
      if (attempt === 2) {
        console.warn('pdf_exports collection remained unavailable; export history was skipped');
        return '';
      }
      await wait(attempt === 0 ? 250 : 750);
    }
  }
  return '';
}

/**
 * 方法是什么：下载超管替换的云端模板素材。
 * 方法作用：把 cloud 文件 ID 转换为 PDF 渲染器可嵌入的 base64 图片数据。
 * 为什么添加：服务端渲染不能直接用小程序 image 控件使用的云存储标识。
 */
async function hydrateAssetBuffers(template, agenda, downloadFileValue) {
  template.assetBuffers = {};
  agenda.assetBuffers = {};
  const downloadFile = downloadFileValue || ((options) => common.cloud.downloadFile(options));
  const jobs = [];
  Object.entries(template.assets || {}).forEach(([field, fileID]) => {
    if (String(fileID || '').startsWith('cloud://')) {
      jobs.push(downloadFile({ fileID }).then((result) => {
        template.assetBuffers[field] = Buffer.from(result.fileContent).toString('base64');
      }).catch((error) => {
        throw Object.assign(new Error(`模板图片 ${field} 读取失败，请重新上传后预览`), { code: 'PDF_ASSET_DOWNLOAD_FAILED', cause: error });
      }));
    }
  });
  const meetingGroupQr = agenda.assets && agenda.assets.meetingGroupQr;
  if (String(meetingGroupQr || '').startsWith('cloud://')) {
    jobs.push(downloadFile({ fileID: meetingGroupQr }).then((result) => {
      agenda.assetBuffers.meetingGroupQr = Buffer.from(result.fileContent).toString('base64');
    }).catch((error) => {
      throw Object.assign(new Error('例会群图片读取失败，请重新上传后预览'), { code: 'PDF_ASSET_DOWNLOAD_FAILED', cause: error });
    }));
  }
  await Promise.all(jobs);
}

/**
 * 方法是什么：使用会员库记录补齐议程中的人员信息。
 * 方法作用：按会员 ID 或姓名恢复教育进度、职位及当前俱乐部字段。
 * 为什么添加：旧草稿可能只保存姓名，PDF 导出仍必须显示完整会员格式。
 */
function hydrateAgendaMembers(agenda, memberships) {
  const members = memberships || [];
  const memberById = new Map(members.map((member) => [String(member._id || member.id || ''), member]));
  const hydratePerson = (person) => {
    if (!person) {
      return;
    }
    const memberId = String(person.memberId || '');
    const rawName = person.rawName || person.displayNameZh || person.displayNameEn || '';
    const nameMatch = rawName ? common.parser.matchMemberByName(rawName, members) : {};
    const member = memberById.get(memberId) || (nameMatch.matched ? nameMatch.member : null);
    if (!member) {
      return;
    }
    Object.assign(person, {
      memberId: member._id || member.id || person.memberId || '',
      displayNameZh: member.nameZh || person.displayNameZh || rawName,
      displayNameEn: member.nameEn || person.displayNameEn || rawName,
      educationAwards: member.educationAwards || '',
      educationProgress: member.educationProgress || '',
      pathNameZh: member.pathNameZh || '',
      pathNameEn: member.pathNameEn || '',
      officerTitleZh: member.officerTitleZh || '',
      officerTitleEn: member.officerTitleEn || '',
      clubZh: '',
      clubEn: '',
      unresolved: false
    });
  };
  (agenda.sections || []).forEach((section) => {
    const rows = section.type === 'row' ? [section.row] : section.children || [];
    rows.filter(Boolean).forEach((row) => {
      hydratePerson(row.person);
      hydratePerson(row.speaker);
      hydratePerson(row.evaluator);
      (row.persons || []).forEach(hydratePerson);
    });
  });
  return agenda;
}

async function hydrateAgendaMembersFromDb(agenda) {
  const res = await common.getCollection('memberships').where({ clubId: common.config.getConfig().clubId }).limit(100).get();
  hydrateAgendaMembers(agenda, res.data || []);
  const club = await common.getClubContext();
  const clubZh = club.shortNameZh || club.nameZh || '';
  const clubEn = club.shortNameEn || club.nameEn || '';
  const apply = (person) => { if (person && person.memberId) { person.clubZh = clubZh; person.clubEn = clubEn; } };
  (agenda.sections || []).forEach((section) => {
    const rows = section.type === 'row' ? [section.row] : section.children || [];
    rows.filter(Boolean).forEach((row) => { apply(row.person); apply(row.speaker); apply(row.evaluator); (row.persons || []).forEach(apply); });
  });
  return agenda;
}

/**
 * 方法是什么：使用会员库记录补齐议程中的人员信息。
 * 方法作用：按会员 ID 或姓名恢复教育进度、职位及当前俱乐部字段。
 * 为什么添加：旧草稿可能只保存姓名，PDF 导出仍必须显示完整会员格式。
 */
function hydrateAgendaMembers(agenda, memberships) {
  const members = memberships || [];
  const memberById = new Map(members.map((member) => [String(member._id || member.id || ''), member]));
  const hydratePerson = (person) => {
    if (!person) {
      return;
    }
    const memberId = String(person.memberId || '');
    const rawName = person.rawName || person.displayNameZh || person.displayNameEn || '';
    const matched = memberById.get(memberId) || (rawName && common.parser.matchMemberByName(rawName, members).member);
    if (!matched) {
      return;
    }
    Object.assign(person, {
      memberId: matched._id || matched.id || person.memberId || '',
      displayNameZh: matched.nameZh || person.displayNameZh || rawName,
      displayNameEn: matched.nameEn || person.displayNameEn || rawName,
      educationAwards: matched.educationAwards || '',
      educationProgress: matched.educationProgress || '',
      pathNameZh: matched.pathNameZh || '',
      pathNameEn: matched.pathNameEn || '',
      officerTitleZh: matched.officerTitleZh || '',
      officerTitleEn: matched.officerTitleEn || '',
      clubZh: '',
      clubEn: '',
      unresolved: false
    });
  };
  (agenda.sections || []).forEach((section) => {
    const rows = section.type === 'row' ? [section.row] : section.children || [];
    rows.filter(Boolean).forEach((row) => {
      hydratePerson(row.person);
      hydratePerson(row.speaker);
      hydratePerson(row.evaluator);
      (row.persons || []).forEach(hydratePerson);
    });
  });
  return agenda;
}

async function hydrateAgendaMembersFromDb(agenda) {
  const res = await common.getCollection('memberships').where({ clubId: common.config.getConfig().clubId }).limit(100).get();
  hydrateAgendaMembers(agenda, res.data || []);
  const club = await common.getClubContext();
  const clubZh = club.shortNameZh || club.nameZh || '';
  const clubEn = club.shortNameEn || club.nameEn || '';
  const apply = (person) => { if (person && person.memberId) { person.clubZh = clubZh; person.clubEn = clubEn; } };
  (agenda.sections || []).forEach((section) => {
    const rows = section.type === 'row' ? [section.row] : section.children || [];
    rows.filter(Boolean).forEach((row) => { apply(row.person); apply(row.speaker); apply(row.evaluator); (row.persons || []).forEach(apply); });
  });
  return agenda;
}

/**
 * 方法是什么：处理议程 PDF 导出云函数请求。
 * 方法作用：读取议程、生成中/英文 PDF、上传云存储并返回文件 ID。
 * 为什么添加：PDF 生成需要服务端能力，小程序端只负责触发和预览结果。
 */
async function main(event) {
  try {
    common.initCloud();
    await common.assertClubAccess(event);
    common.setRequestContext(event);
    const openid = common.getOpenid();
    const agendaId = common.CURRENT_AGENDA_ID;
    const agenda = await loadAgenda();
    if (!agenda) {
      return common.fail('AGENDA_NOT_FOUND', '议程不存在');
    }
    if (agenda.ownerOpenid !== openid && !(await common.isMeetingEditor(openid))) {
      return common.fail('FORBIDDEN', '只能导出自己的议程');
    }
    const language = common.agendaModel.normalizeLanguage(agenda.meetingInfo && agenda.meetingInfo.language);
    const template = common.agendaModel.resolveTemplateLocale(await common.getAgendaTemplate(), language);
    await hydrateAgendaMembersFromDb(agenda);
    await hydrateAssetBuffers(template, agenda);
    const buffer = await common.pdfRenderer.renderAgendaPdf(agenda, language, template);
    const fileName = buildPdfFileName();
    const fileID = await uploadPdf(buffer, fileName);
    const exportId = await saveExportRecord(agendaId, language, fileID, openid);
    return common.ok({ exportId, fileID, fileName });
  } catch (error) {
    return common.handleError(error);
  }
}

exports.main = main;
exports.saveExportRecord = saveExportRecord;
exports.buildPdfFileName = buildPdfFileName;
exports.buildPdfCloudPath = buildPdfCloudPath;
exports.hydrateAgendaMembers = hydrateAgendaMembers;
exports.hydrateAssetBuffers = hydrateAssetBuffers;
