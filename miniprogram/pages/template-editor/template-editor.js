const app = getApp();
const cloud = require('../../utils/cloud');
const agendaUtil = require('../../utils/agenda');

/**
 * 方法是什么：估算模板多行输入框的内容高度。
 * 方法作用：按现有换行与中英文字符宽度给出初始高度。
 * 为什么添加：原生 textarea 的默认高度大于短文案所需空间。
 */
function textareaHeight(value) {
  const text = String(value || '');
  const width = wx.getSystemInfoSync().windowWidth || 375;
  const unitsPerLine = Math.max(24, Math.floor((width - 72) / 8));
  const lines = text.split(/\r?\n/).reduce((count, line) => {
    const units = Array.from(line).reduce((sum, char) => sum + (/[^\x00-\xff]/.test(char) ? 2 : 1), 0);
    return count + Math.max(1, Math.ceil(units / unitsPerLine));
  }, 0);
  return Math.max(82, lines * 44 + 32);
}

Page({
  data: {
    loading: true,
    saving: false,
    memberOptions: [],
    memberLabels: [],
    officerMemberIndexes: [],
    textFields: { achievements: '' },
    textareaHeights: {},
    logoPreviewSrc: '',
    template: agendaUtil.createDefaultTemplate()
  },

  /**
   * 方法是什么：加载模拟超管模板编辑器。
   * 方法作用：校验本地模式并读取当前全局模板。
   * 为什么添加：普通会员不能进入固定内容和议程规则维护界面。
   */
  async onLoad() {
    await app.login();
    if (!app.isAdmin()) {
      wx.showToast({ title: '仅管理员可编辑模板', icon: 'none' });
      wx.navigateBack();
      return;
    }
    try {
      const [templateData, memberData] = await Promise.all([
        cloud.callCloud('agendaTemplate', { action: 'get' }),
        cloud.callCloud('adminMemberships', { action: 'list', pageSize: 100 })
      ]);
      const memberOptions = (memberData.list || []).map((member) => ({
        label: [member.nameZh, member.nameEn, member.nickName].filter(Boolean).join(' / ') || '未命名会员',
        member
      }));
      const template = agendaUtil.normalizeTemplate(templateData.template);
      const achievements = template.locales.zh.page2.achievements || [];
      template.locales.zh.page2.achievements = achievements.map((line) =>
        String(line).replace(/2024\s*史麦德利殊荣奖/g, '2024、2025斯梅德利殊荣奖')
      );
      const officerMemberIndexes = (template.locales.zh.page2.officers || []).map((officer) => memberOptions.findIndex((option) => {
        const member = option.member;
        return member._id === officer.memberId || [member.nameZh, member.nameEn, member.nickName].filter(Boolean).some((name) => String(officer.name || '').includes(name));
      }));
      const textFields = this.buildTextFields(template);
      const fixed = template.locales.zh.fixedContent;
      const textareaHeights = {};
      ['charter', 'meetingTime', 'venue', 'fees', 'tabooTopics', 'missionEn', 'missionZh'].forEach((field) => {
        textareaHeights[field] = textareaHeight(fixed[field]);
      });
      textareaHeights.attendanceFee = textareaHeight(template.attendanceFee);
      textareaHeights.achievements = textareaHeight(textFields.achievements);
      this.setData({
        template,
        textFields,
        textareaHeights,
        memberOptions,
        memberLabels: memberOptions.map((option) => option.label || '未命名会员'),
        officerMemberIndexes,
        loading: false
      });
      this.loadLogoPreview(template.assets.logo);
      if (!memberOptions.length) {
        wx.showToast({ title: '会员列表为空，请先维护会员数据', icon: 'none' });
      }
    } catch (error) {
      this.setData({ loading: false });
      cloud.showError(error);
    }
  },

  /**
   * 方法是什么：构建数组字段的文本表示。
   * 方法作用：把列表和计时表转换成 textarea 可编辑的换行文本。
   * 为什么添加：小程序原生表单不适合逐项维护大量固定文案。
   */
  buildTextFields(template) {
    const locale = template.locales.zh;
    return {
      winners: (locale.sidebar.winners || []).map((item) => `${item.label}|${item.value}`).join('\n'),
      timerRules: (locale.timerRules || []).map((row) => row.join('|')).join('\n'),
      pathways: (locale.page2.pathways || []).join('\n'),
      achievements: (locale.page2.achievements || []).join('\n'),
      meetingFlow: (locale.page2.meetingFlow || []).join('\n'),
      benefits: (locale.page2.benefits || []).join('\n')
    };
  },

  /**
   * 方法是什么：修改模板对象字段。
   * 方法作用：按 group 和 field 更新固定文案、设置或第二页字符串。
   * 为什么添加：大量文本输入可以共用安全的嵌套对象更新逻辑。
   */
  handleTemplateInput(event) {
    const group = event.currentTarget.dataset.group;
    const field = event.currentTarget.dataset.field;
    if (group !== 'fixedContent' || !['clubTitle', 'charter', 'meetingTime', 'venue', 'fees', 'tabooTopics', 'missionEn', 'missionZh'].includes(field)) {
      return;
    }
    this.setData({
      [`template.locales.zh.${group}.${field}`]: event.detail.value,
      [`textareaHeights.${field}`]: Math.max(this.data.textareaHeights[field] || 82, textareaHeight(event.detail.value))
    });
  },

  /**
   * 方法是什么：修改模板共享的参会费用。
   * 方法作用：把管理员输入写入模板独立字段。
   * 为什么添加：报名页费用不能复用入会费用说明。
   */
  handleAttendanceFeeInput(event) {
    this.setData({
      'template.attendanceFee': event.detail.value,
      'textareaHeights.attendanceFee': Math.max(this.data.textareaHeights.attendanceFee || 82, textareaHeight(event.detail.value))
    });
  },

  /**
   * 方法是什么：修改模板共享设置。
   * 方法作用：更新中英文模板共同使用的签到和主流程时间锚点。
   * 为什么添加：时间规则不属于任一语言文案，不能写入 locale。
   */
  handleSharedTemplateInput(event) {
    const template = agendaUtil.cloneJson(this.data.template);
    const group = event.currentTarget.dataset.group;
    template[group] = template[group] || {};
    template[group][event.currentTarget.dataset.field] = event.detail.value;
    this.setData({ template });
  },

  /**
   * 方法是什么：修改模板列表文本。
   * 方法作用：保存 textarea 状态并同步转换获奖、计时或第二页数组。
   * 为什么添加：列表数据保存前必须恢复为结构化数组供预览和 PDF 使用。
   */
  handleTextListInput(event) {
    const key = event.currentTarget.dataset.key;
    const lines = event.detail.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
    let path;
    let value;
    if (key === 'winners') {
      path = 'template.locales.zh.sidebar.winners';
      value = lines.map((line) => {
        const parts = line.split('|');
        return { label: parts[0] || '', value: parts.slice(1).join('|') || '' };
      });
    } else if (key === 'timerRules') {
      path = 'template.locales.zh.timerRules';
      value = lines.map((line) => line.split('|'));
    } else {
      path = `template.locales.zh.page2.${key}`;
      value = lines;
    }
    this.setData({
      [`textFields.${key}`]: event.detail.value,
      [path]: value,
      [`textareaHeights.${key}`]: Math.max(this.data.textareaHeights[key] || 82, textareaHeight(event.detail.value))
    });
  },

  /**
   * 方法是什么：记录文本框拖动开始的位置。
   * 方法作用：保存手指纵坐标和当前文本框高度。
   * 为什么添加：模板输入框需要允许用户手动增加可见编辑区域。
   */
  startTextareaResize(event) {
    const field = event.currentTarget.dataset.field;
    const touch = event.touches && event.touches[0];
    if (!field || !touch) return;
    this.textareaResize = { field, startY: touch.pageY, height: this.data.textareaHeights[field] || 82 };
  },

  /**
   * 方法是什么：按手指移动距离调整文本框高度。
   * 方法作用：将屏幕像素转换为小程序 rpx 并更新当前输入框。
   * 为什么添加：多行文案需要可按需扩大的编辑空间。
   */
  moveTextareaResize(event) {
    const resize = this.textareaResize;
    const touch = event.touches && event.touches[0];
    if (!resize || !touch) return;
    const width = wx.getSystemInfoSync().windowWidth || 375;
    const height = Math.max(82, Math.round(resize.height + (touch.pageY - resize.startY) * 750 / width));
    this.setData({ [`textareaHeights.${resize.field}`]: height });
  },

  /**
   * 方法是什么：结束文本框高度拖动。
   * 方法作用：清除本次拖动的手指位置。
   * 为什么添加：下次拖动应以新的文本框高度为起点。
   */
  endTextareaResize() {
    this.textareaResize = null;
  },

  /**
   * 方法是什么：修改议程规则字段。
   * 方法作用：更新标题、默认时长和普通会员字段权限。
   * 为什么添加：模拟超管需要在不改代码的情况下维护基础信息边界。
   */
  handleRuleInput(event) {
    const template = agendaUtil.cloneJson(this.data.template);
    const rule = template.agendaRules[Number(event.currentTarget.dataset.index)];
    const field = event.currentTarget.dataset.field;
    if (field === 'duration') {
      rule[field] = Math.max(Number(event.detail.value) || 0, 0);
    } else if (field.startsWith('member')) {
      rule[field] = Boolean(event.detail.value.length);
    } else {
      rule[field] = event.detail.value;
    }
    this.setData({ template });
  },

  /**
   * 方法是什么：修改干事表字段。
   * 方法作用：维护第二页角色、姓名、电话和微信，并同步会长默认人员。
   * 为什么添加：干事信息会定期换届且会长还被开场和尾声环节引用。
   */
  handleOfficerInput(event) {
    const template = agendaUtil.cloneJson(this.data.template);
    const index = Number(event.currentTarget.dataset.index);
    const field = event.currentTarget.dataset.field;
    const value = event.detail.value;
    ['zh', 'en'].forEach((localeKey) => {
      const officer = template.locales[localeKey].page2.officers[index];
      if (officer) officer[field] = value;
    });
    template.page2.officers[index][field] = value;
    this.setData({ template });
  },

  /**
   * 方法是什么：选择干事对应的俱乐部会员。
   * 方法作用：将会员 ID、正式姓名和已有电话写入模板干事记录。
   * 为什么添加：干事姓名必须从会员库选择，避免手工输入产生不一致。
   */
  chooseOfficerMember(event) {
    const index = Number(event.detail.value);
    const option = this.data.memberOptions[index];
    if (!option) return;
    const template = agendaUtil.cloneJson(this.data.template);
    const officerIndex = Number(event.currentTarget.dataset.index);
    const officer = template.locales.zh.page2.officers[officerIndex];
    if (!officer) return;
    const member = option.member;
    const contact = {
      memberId: member._id,
      name: [member.nameZh, member.nameEn].filter(Boolean).join(' ') || member.nickName || '',
      phone: member.phone || ''
    };
    ['zh', 'en'].forEach((localeKey) => {
      const localeOfficer = template.locales[localeKey].page2.officers[officerIndex];
      if (localeOfficer) Object.assign(localeOfficer, contact);
    });
    Object.assign(template.page2.officers[officerIndex], contact);
    const officerMemberIndexes = this.data.officerMemberIndexes.slice();
    officerMemberIndexes[officerIndex] = index;
    this.setData({ template, officerMemberIndexes });
  },

  /**
   * 方法是什么：替换模板图片素材。
   * 方法作用：选择图片并将 Logo、固定二维码或教育体系图上传云存储。
   * 为什么添加：固定素材属于模拟超管可维护模板内容。
   */
  async replaceAsset(event) {
    try {
      const field = event.currentTarget.dataset.field;
      if (!['logo', 'officialQr', 'membershipQr'].includes(field)) {
        return;
      }
      const media = await wx.chooseMedia({ count: 1, mediaType: ['image'], sourceType: ['album', 'camera'] });
      const file = media.tempFiles && media.tempFiles[0];
      if (!file) {
        return;
      }
      const extension = String(file.tempFilePath).split('.').pop() || 'png';
      const upload = await wx.cloud.uploadFile({ cloudPath: `template-assets/${field}-${Date.now()}.${extension}`, filePath: file.tempFilePath });
      const template = agendaUtil.cloneJson(this.data.template);
      template.assets[field] = upload.fileID;
      this.setData({ template });
      if (field === 'logo') this.loadLogoPreview(upload.fileID);
    } catch (error) {
      if (!String(error && error.errMsg || '').includes('cancel')) {
        cloud.showError(error);
      }
    }
  },

  /**
   * 方法是什么：读取模板 Logo 的可预览地址。
   * 方法作用：把云存储文件标识转换为小程序图片可用的临时地址。
   * 为什么添加：重新打开模板编辑器时必须能预览已上传的 Logo。
   */
  async loadLogoPreview(source) {
    if (!String(source || '').startsWith('cloud://')) {
      this.setData({ logoPreviewSrc: source || '' });
      return;
    }
    try {
      const result = await wx.cloud.getTempFileURL({ fileList: [source] });
      const file = result.fileList && result.fileList[0];
      if (file && file.tempFileURL && this.data.template.assets.logo === source) {
        this.setData({ logoPreviewSrc: file.tempFileURL });
      }
    } catch (error) {
      cloud.showError(error);
    }
  },

  /**
   * 方法是什么：保存全局模板。
   * 方法作用：提交固定内容、素材、规则和第二页资料到模板单例。
   * 为什么添加：所有当前草稿的预览和导出需要立即使用超管最新修改。
   */
  async saveTemplate() {
    if (this.data.saving) return false;
    this.setData({ saving: true });
    try {
      const data = await cloud.callCloud('agendaTemplate', { action: 'save', template: this.data.template });
      const template = agendaUtil.normalizeTemplate(data.template);
      this.setData({ template, textFields: this.buildTextFields(template) });
      cloud.showSuccess('模板已保存');
      return true;
    } catch (error) {
      cloud.showError(error);
      return false;
    } finally {
      this.setData({ saving: false });
    }
  },

  /**
   * 方法是什么：保存模板后打开预览。
   * 方法作用：使用当前草稿检查模板修改后的两页实际效果。
   * 为什么添加：固定内容变化后必须在导出前完成可视化确认。
   */
  async previewTemplate() {
    const saved = await this.saveTemplate();
    if (!saved) {
      return;
    }
    const agenda = app.globalData.currentAgenda;
    const query = agenda && agenda._id ? `?id=${agenda._id}` : '';
    wx.navigateTo({ url: `/pages/template-preview/template-preview${query}` });
  }
});
