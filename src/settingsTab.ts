import { App, Notice, PluginSettingTab, Setting } from 'obsidian';
import type MemoFlowPlugin from './main';
import type { LocationType } from './types';
import { DEFAULT_SETTINGS } from './defaults';

export class MemoflowSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: MemoFlowPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass('mf-settings');
    const s = this.plugin.settings;

    containerEl.createEl('h2', { text: 'MemoFlow 随想流 · 设置' });
    containerEl.createDiv({
      cls: 'mf-setting-intro',
      text: '全部功能免费开放，无任何激活/订阅限制。所有数据均以纯 Markdown / Canvas 存放在你的知识库中。',
    });

    // Section: Save locations
    containerEl.createEl('h3', { text: '📥 记录与保存位置' });
    const locNames: Record<LocationType, string> = {
      DAILY: 'DAILY（每日笔记 10 Journal）',
      JOURNAL: 'JOURNAL（周期笔记：周/月/年）',
      FILE: 'FILE（单文件汇集）',
      MULTI: 'MULTI（每条独立 Markdown 文件）',
      CANVAS: 'CANVAS（写入 Obsidian 画布节点）',
    };
    for (const loc of s.locations) {
      new Setting(containerEl)
        .setName(locNames[loc.value])
        .setDesc('勾选启用；目标栏在 DAILY 下可填「章节标题」或留空按位置插入，FILE/MULTI/CANVAS 下填路径')
        .addToggle((t) =>
          t.setValue(loc.enabled).onChange(async (v) => {
            loc.enabled = v;
            if (!s.locations.some((l) => l.enabled)) loc.enabled = true;
            if (!s.locations.find((l) => l.value === s.defaultLocation)?.enabled) {
              s.defaultLocation = s.locations.find((l) => l.enabled)!.value;
            }
            await this.plugin.saveSettings();
            this.display();
          }),
        )
        .addText((t) =>
          t.setPlaceholder(loc.value === 'DAILY' || loc.value === 'JOURNAL' ? '插入章节标题（可选）' : '文件或文件夹路径').setValue(loc.target).onChange(async (v) => {
            loc.target = v.trim();
            await this.plugin.saveSettings();
          }),
        );
    }

    new Setting(containerEl)
      .setName('默认保存位置')
      .addDropdown((dd) => {
        for (const loc of s.locations.filter((l) => l.enabled)) dd.addOption(loc.value, locNames[loc.value]);
        dd.setValue(s.defaultLocation).onChange(async (v) => {
          s.defaultLocation = v as LocationType;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName('日记目录 (Daily)')
      .setDesc('默认 10 Journal')
      .addText((t) => t.setValue(s.dailyFolder).onChange(async (v) => {
        s.dailyFolder = v.trim().replace(/\/$/, '');
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName('日记文件名格式')
      .setDesc('默认 YYYY-MM-DD')
      .addText((t) => t.setValue(s.dailyFormat).onChange(async (v) => {
        s.dailyFormat = v.trim() || 'YYYY-MM-DD';
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName('新建日记模板路径')
      .setDesc('留空则使用默认「# YYYY-MM-DD」标题；也可以留空交给核心 Daily Notes 模板')
      .addText((t) => t.setPlaceholder('90 Engineering/Templates/日课模板').setValue(s.dailyTemplate).onChange(async (v) => {
        s.dailyTemplate = v.trim();
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName('周期笔记粒度 (JOURNAL)')
      .setDesc('JOURNAL 保存位置对应的周期')
      .addDropdown((dd) => {
        dd.addOption('day', '每日 (day)')
          .addOption('week', '每周 (week)')
          .addOption('month', '每月 (month)')
          .addOption('year', '每年 (year)')
          .setValue(s.journalGranularity)
          .onChange(async (v) => {
            s.journalGranularity = v as typeof s.journalGranularity;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('自动附加标签')
      .setDesc('每次保存 Memo 时自动追加的标签（空格分隔，可带 #）')
      .addToggle((t) => t.setValue(s.autoTagEnabled).onChange(async (v) => {
        s.autoTagEnabled = v;
        await this.plugin.saveSettings();
      }))
      .addText((t) => t.setPlaceholder('#memo #闪念').setValue(s.autoTags).onChange(async (v) => {
        s.autoTags = v;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName('前缀与时间格式')
      .setDesc('每条 Memo 的列表符号与开头时间格式（默认「- 」和 HH:mm，与 Thino 日记兼容）')
      .addText((t) => t.setPlaceholder('- ').setValue(s.defaultPrefix).onChange(async (v) => {
        s.defaultPrefix = v || '- ';
        await this.plugin.saveSettings();
      }))
      .addText((t) => t.setPlaceholder('HH:mm').setValue(s.insertTimeFormat).onChange(async (v) => {
        s.insertTimeFormat = v.trim() || 'HH:mm';
        await this.plugin.saveSettings();
      }));

    // Section: Index scope
    containerEl.createEl('h3', { text: '🔍 索引与扫描范围' });
    new Setting(containerEl)
      .setName('扫描整个知识库')
      .setDesc('开启后会索引所有 Markdown 文件中的顶层列表项（含时间前缀的项）；关闭时只扫描日记目录和下方额外目录')
      .addToggle((t) => t.setValue(s.scanAllVault).onChange(async (v) => {
        s.scanAllVault = v;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName('额外扫描目录（每行一个）')
      .setDesc('例如：00 Inbox、60 Content。也可以把 MemoFlow 自定义保存文件夹放在这里')
      .addTextArea((t) => {
        t.inputEl.rows = 3;
        t.setValue(s.extraScanFolders).onChange(async (v) => {
          s.extraScanFolders = v;
          await this.plugin.saveSettings();
        });
      });

    // Section: UI
    containerEl.createEl('h3', { text: '🎨 界面与视图' });
    new Setting(containerEl)
      .setName('默认视图模式')
      .addDropdown((dd) => {
        dd.addOption('list', '列表视图')
          .addOption('chat', '对话/聊天视图')
          .addOption('grid', '卡片网格视图')
          .addOption('waterfall', '瀑布流视图')
          .setValue(s.defaultView)
          .onChange(async (v) => {
            s.defaultView = v as typeof s.defaultView;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('主题配色')
      .addDropdown((dd) => {
        dd.addOption('default', '跟随 Obsidian 主题')
          .addOption('clean', '极简白')
          .addOption('paper', '纸感米黄')
          .addOption('dark-gold', '暖金暗色')
          .setValue(s.defaultTheme)
          .onChange(async (v) => {
            s.defaultTheme = v as typeof s.defaultTheme;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('紧凑模式')
      .addToggle((t) => t.setValue(s.compactMode).onChange(async (v) => {
        s.compactMode = v;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName('显示时间 / 来源文件 / 来源跳转')
      .addToggle((t) => t.setValue(s.showTime).setTooltip('显示时间').onChange(async (v) => {
        s.showTime = v;
        await this.plugin.saveSettings();
      }))
      .addToggle((t) => t.setValue(s.showSourceLink).setTooltip('显示来源文件').onChange(async (v) => {
        s.showSourceLink = v;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName('热力图主题色')
      .addColorPicker((c) => c.setValue(s.heatmapColor || '#d97757').onChange(async (v) => {
        s.heatmapColor = v;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName('每日记录目标条数')
      .addText((t) => t.setValue(String(s.memoDailyTarget)).onChange(async (v) => {
        const n = parseInt(v, 10);
        if (n > 0) s.memoDailyTarget = n;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName('分享卡片昵称')
      .setDesc('分享卡顶部显示的名字（留空则取下方落款的第一段，如「语霖」）')
      .addText((t) => t.setValue(s.shareAuthorName || '').onChange(async (v) => {
        s.shareAuthorName = v;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName('分享卡片头像')
      .setDesc('知识库内图片路径（如 avatars/me.png）或网络图片 URL，留空则显示昵称首字印章')
      .addText((t) => t.setValue(s.shareAvatarPath || '').onChange(async (v) => {
        s.shareAvatarPath = v;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName('分享卡片落款')
      .setDesc('生成分享图片时底部显示的署名')
      .addText((t) => t.setValue(s.footerSignature).onChange(async (v) => {
        s.footerSignature = v;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName('分享卡片显示二维码')
      .setDesc('右下角显示二维码，开启后使用下方配置的二维码图片')
      .addToggle((t) => t.setValue(s.shareQrEnabled !== false).onChange(async (v) => {
        s.shareQrEnabled = v;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName('分享卡片二维码图片')
      .setDesc('知识库内二维码图片路径（如 90 Engineering/Attachments/images/xxx.jpg），填了就原样绘制这张图；留空则根据正文生成文本二维码')
      .addText((t) => t.setValue(s.shareQrImagePath || '').setPlaceholder('知识库内二维码图片路径，留空则生成文本二维码').onChange(async (v: string) => {
        s.shareQrImagePath = v;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName('二维码上方引导文案')
      .setDesc('自定义二维码图片旁/上方的小字提示（仅在使用自定义二维码图片时显示）')
      .addText((t) => t.setValue(s.shareQrCaption || '').onChange(async (v) => {
        s.shareQrCaption = v;
        await this.plugin.saveSettings();
      }));

    // Section: HTTP API
    containerEl.createEl('h3', { text: '🌐 本地 HTTP API（免费开放）' });
    containerEl.createDiv({
      cls: 'mf-setting-intro',
      text: '开启后可用 curl、快捷指令、Raycast 或任意脚本写入随想：POST /api/memos，Body 为 JSON {"content":"...","location":"DAILY"}。',
    });
    new Setting(containerEl)
      .setName('启用本地 HTTP API')
      .addToggle((t) => t.setValue(s.enableHttpApi).onChange(async (v) => {
        s.enableHttpApi = v;
        await this.plugin.saveSettings();
        await this.plugin.httpServer.restart();
        new Notice(v ? `HTTP API 已启动：http://${s.httpApiIpType}:${s.httpApiPort}` : 'HTTP API 已关闭');
      }));

    new Setting(containerEl)
      .setName('监听地址与端口')
      .addDropdown((dd) => dd.addOption('127.0.0.1', '仅本机 (127.0.0.1)').addOption('0.0.0.0', '局域网可访问 (0.0.0.0)').setValue(s.httpApiIpType).onChange(async (v) => {
        s.httpApiIpType = v as '127.0.0.1' | '0.0.0.0';
        await this.plugin.saveSettings();
        await this.plugin.httpServer.restart();
      }))
      .addText((t) => t.setValue(String(s.httpApiPort)).onChange(async (v) => {
        const p = Number(v);
        if (p >= 1024 && p <= 65535) {
          s.httpApiPort = p;
          await this.plugin.saveSettings();
          await this.plugin.httpServer.restart();
        }
      }));

    new Setting(containerEl)
      .setName('访问令牌 (Token)')
      .setDesc('留空则不校验（默认仅监听本机 127.0.0.1 足够安全）；设置后请求需带 Authorization: Bearer <token>')
      .addText((t) => t.setValue(s.httpApiToken).onChange(async (v) => {
        s.httpApiToken = v.trim();
        await this.plugin.saveSettings();
      }));

    // Section: reset & usage
    containerEl.createEl('h3', { text: '🧩 外部联动与命令' });
    new Setting(containerEl)
      .setName('URL Scheme 协议捕获')
      .setDesc('浏览器或快捷指令可直接打开：obsidian://memoflow?content=你的想法&location=DAILY')
      .addButton((b) => b.setButtonText('复制示例链接').onClick(() => {
        navigator.clipboard?.writeText('obsidian://memoflow?content=' + encodeURIComponent('来自外部的测试想法 #memo') + '&location=DAILY');
        new Notice('已复制协议链接');
      }));

    new Setting(containerEl)
      .setName('恢复默认设置')
      .addButton((b) => b.setButtonText('重置设置').setWarning().onClick(async () => {
        const keepHttp = { enableHttpApi: false, httpApiToken: s.httpApiToken };
        Object.assign(this.plugin.settings, JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), keepHttp);
        await this.plugin.saveSettings();
        this.display();
        new Notice('已恢复默认设置');
      }));
  }
}
