const app = getApp();
const cloud = require('../../utils/cloud');
const agendaUtil = require('../../utils/agenda');
const meetingService = require('../../services/meeting-service');

function summarizeAgenda(agenda) {
  const info = agenda && agenda.meetingInfo;
  if (!info) return null;
  return {
    meetingNo: info.meetingNo || '',
    date: info.date || '',
    startTime: info.startTime || '',
    endTime: info.endTime || ''
  };
}

Page({
  data: {
    summary: null,
    isAdmin: false,
    isMeetingEditor: false,
    isSuperAdmin: false,
    isGuest: true,
    identityText: '宾客',
    openingEditor: false,
    creatingSignup: false
  },

  /**
   * 方法是什么：议程表入口页显示回调。
   * 方法作用：先显示内存摘要，再仅向云端读取期数和时间字段。
   * 为什么添加：避免进入页面时下载完整议程导致白屏和闪烁。
   */
  async onShow() {
    await app.login();
    const identity = app.globalData.identity || {};
    const localSummary = summarizeAgenda(app.globalData.currentAgenda);
    this.setData({
      isAdmin: app.isAdmin(),
      isMeetingEditor: app.isMeetingEditor(),
      isSuperAdmin: app.isSuperAdmin(),
      isGuest: identity.role === 'guest',
      identityText: identity.role === 'guest' ? '宾客' : `${identity.name || '未命名会员'} · ${identity.roleLabel || '会员'}`,
      ...(localSummary ? { summary: localSummary } : {})
    });
    this.loadSummary();
  },

  async loadSummary() {
    try {
      const data = await meetingService.query('summary');
      this.setData({ summary: data.summary || null });
    } catch (error) {
      console.warn('load agenda summary failed', error);
    }
  },

  async loadAgenda() {
      const data = await meetingService.query('current');
    const agenda = data.agenda || null;
    app.setCurrentAgenda(agenda);
    this.setData({ summary: summarizeAgenda(agenda) });
    return agenda;
  },

  async ensureAgenda() {
    const current = await this.loadAgenda();
    if (current) return current;
    const data = await meetingService.save(agendaUtil.createEmptyAgenda());
    app.setCurrentAgenda(data.agenda);
    this.setData({ summary: summarizeAgenda(data.agenda) });
    return data.agenda;
  },

  async goEditor() {
    if (this.data.openingEditor || this.data.creatingSignup) return;
    this.setData({ openingEditor: true });
    try {
      const agenda = await this.ensureAgenda();
      wx.navigateTo({ url: `/pages/editor/editor?id=${agenda._id}` });
    } catch (error) {
      cloud.showError(error);
    } finally {
      this.setData({ openingEditor: false });
    }
  },

  async goSignup() {
    if (this.data.openingEditor || this.data.creatingSignup) return;
    if (this.data.isGuest) {
      if (!this.data.summary) {
        cloud.showError(new Error('当前会议尚未开放报名'));
        return;
      }
      wx.navigateTo({ url: '/pages/signup/signup' });
      return;
    }
    this.setData({ creatingSignup: true });
    try {
      const agenda = await this.ensureAgenda();
      await meetingService.signup('create');
      wx.navigateTo({ url: '/pages/signup/signup' });
    } catch (error) {
      cloud.showError(error);
    } finally {
      this.setData({ creatingSignup: false });
    }
  },

  goTemplate() {
    if (this.data.openingEditor || this.data.creatingSignup) return;
    wx.navigateTo({ url: '/pages/template-editor/template-editor' });
  }
});
