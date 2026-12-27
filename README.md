/**
 * 决策收口报告：从会议账本、决策卡、评审与转录派生一份可交付的一页式结论。
 *
 * 与完整会议档案的分工：export_meeting 保留完整证据链；本模块只回答
 * “这场会最后定了什么、为什么、还要注意什么”，每条结论尽量带来源。
 * 不从对话里重新猜结论——只整理已经落在账本/记录上的事实；缺失就明说。
 */
import { CLAIM_STATUS_LABEL, tallyClaims } from './claims.ts';
import { collectEvidenceCards } from './evidence-card.ts';
const STATUS_LABEL = {
    open: '未决',
    accepted: '已采纳',
    rejected: '已驳回',
    parked: '已搁置',
};
const ADJUDICATOR_LABEL = { user: '用户', captain: '主持人', host: '系统' };
function toBriefDecision(claim) {
    return {
        claimId: claim.id,
        text: claim.text,
        status: claim.status,
        statusLabel: CLAIM_STATUS_LABEL[claim.status] ?? STATUS_LABEL[claim.status],
        ...(claim.adjudgedBy === undefined ? {} : { decidedBy: ADJUDICATOR_LABEL[claim.adjudgedBy] ?? claim.adjudgedBy }),
        ...(claim.reason === undefined || claim.reason === '' ? {} : { reason: claim.reason }),
        ...(claim.utteranceId === '' ? {} : { source: claim.utteranceId }),
    };
}
export const BRIEF_EXCERPT_LIMIT = 280;
const SELECTION_LIMIT = BRIEF_EXCERPT_LIMIT;
/** 选区不切坏代理对；索引始终指向原始转录。 */
function excerpt(text, length = SELECTION_LIMIT) {
    let right = Math.min(length, text.length);
    if ((text.charCodeAt(right - 1) & 0xfc00) === 0xd800)
        right--;
    const raw = text.slice(0, right);
    const visible = raw.trimEnd();
    return { text: visible, truncated: right < text.length, span: { left: 0, right: raw.length } };
}
/** 仅接受逐字存在的引文；长引文只展示前缀，定位范围仍指向原文整段。 */
function quoteAt(text, quote) {
    if (quote.trim() === '')
        return undefined;
    const left = text.indexOf(quote);
    if (left < 0 || quote === '')
        return undefined;
    if (quote.length <= SELECTION_LIMIT)
        return { text: quote, truncated: false, span: { left, right: left + quote.length } };
    const shown = excerpt(quote);
    return { text: shown.text, truncated: true,
        span: { left, right: left + quote.length } };
}
/** 每个块只取自己的行；比较整个行，不让相同前缀命中另一条证据或行动。 */
function blockAt(text, marker, wanted) {
    const tag = `[${marker}]`;
    const rows = [];
    let inBlock = false;
    for (const line of text.matchAll(/[^\r\n]*/g)) {
        const raw = line[0];
        const tagAt = raw.indexOf(tag);
        const after = raw.slice(tagAt < 0 ? 0 : tagAt + tag.length);
        if (tagAt >= 0)
            inBlock = true;
        else if (!inBlock)
            continue;
        else if (raw.trimStart().startsWith('['))
            break;
        for (const item of after.matchAll(/[^\r\n]+/g)) {
            const row = item[0].replace(/^([^\S\r\n]*)(?:[-*•]([^\S\r\n]+))?/u, '').trimEnd();
            if (row.trim() !== '')
                rows.push({ at: (tagAt < 0 ? line.index : line.index + tagAt + tag.length) + item.index + item[0].length - row.length, row });
        }
    }
    const match = wanted === undefined ? rows[0] : rows.find(({ row }) => row.trim() === wanted.trim());
    if (match === undefined)
        return undefined;
    const visible = excerpt(match.row);
    const left = wanted === undefined ? match.at : match.at + match.row.indexOf(wanted.trim());
    return { text: visible.text, truncated: visible.truncated, span: { left, right: match.at + match.row.length } };
}
function recordedPass(pass) {
    return typeof pass === 'number' && Number.isInteger(pass) && pass >= 1 ? pass : undefined;
}
function normalizedText(text) {
    return text.replace(/\s+/g, ' ').trim();
}
function utteranceBody(utterances, id) {
    return id === '' ? undefined : utterances.find((u) => u.id === id);
}
/** 评审认定状态与账本裁决是两回事；只读，不补写或推断用户已经表态。 */
function storedState(view, review) {
    if (view.status === 'pending' || view.status === 'endorsed' || view.status === 'rejected')
        return view.status;
    if (typeof view.endorsed === 'boolean')
        return view.endorsed ? 'endorsed' : 'pending';
    return 'pending';
}
/**
 * 从下一次行动建议的发言里抽取候选行动；没有标记就返回空。
 * 每个条目保留原发言行；去重不吞掉其余条目。
 */
function nextActionsFrom(utterances) {
    const out = [];
    for (let i = utterances.length - 1; i >= 0; i--) {
        const utterance = utterances[i];
        const text = utterance.content ?? '';
        const match = /\[下一步建议\]\s*([\s\S]*?)(?=\n\s*\[|$)/.exec(text);
        const body = match?.[1];
        if (body === undefined || normalizedText(body) === '')
            continue;
        const lines = body.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '');
        for (const line of lines) {
            const cleaned = line.replace(/^[-*•]\s*/, '').trim();
            if (cleaned === '' || out.some((a) => a.text === cleaned))
                continue;
            out.push({ text: cleaned, utterance });
            if (out.length >= 6)
                return out;
        }
    }
    return out;
}
function viewpointOrder(review) {
    const pass = recordedPass(review.reviewPass);
    const groups = [[], []];
    function add(view, p) {
        const state = storedState(view, review);
        groups[state === 'rejected' ? 1 : 0].push({ view, state, ...(p === undefined ? {} : { pass: p }) });
    }
    const ids = new Set(review.viewpoints.map((v) => v.id));
    for (const view of review.viewpoints)
        add(view, pass);
    for (const snapshot of review.history ?? []) {
        const previousPass = recordedPass(snapshot.pass);
        for (const view of snapshot.viewpoints) {
            if (!(ids.has(view.id) && (previousPass === pass || snapshot.viewpoints === review.viewpoints)))
                add(view, previousPass);
        }
    }
    return [...(groups[0] ?? []), ...(groups[1] ?? [])];
}
export function buildDecisionBrief(input) {
    const { meeting, claims, utterances, review } = input;
    // 保持原记录与顺序不变；只取可回到原文的字段。
    const origins = [];
    const empty = { text: '', truncated: false, span: { left: 0, right: 0 } };
    const lineOn = (utterance, marker, wanted) => blockAt(utterance.content ?? '', marker, wanted);
    function joinOrigin(origin) {
        const index = origin.missing === undefined && origin.excerpt.span.left < origin.excerpt.span.right
            ? origins.findIndex((p) => p.missing === undefined && p.utteranceId === origin.utteranceId
                && p.excerpt.span.left === origin.excerpt.span.left && p.excerpt.span.right === origin.excerpt.span.right)
            : origins.indexOf(origin);
        if (index >= 0)
            return `S${String(index + 1).padStart(3, '0')}`;
        origins.push(origin);
        return `S${String(origins.length).padStart(3, '0')}`;
    }
    function utteranceOrigin(kind, recordId, utteranceId, label, options = {}) {
        const utterance = utteranceBody(utterances, utteranceId);
        const actor = options.by ?? options.nodeKey;
        const mismatched = utterance !== undefined && actor !== undefined && actor !== utterance.nodeKey;
        const base = { kind, recordId, utteranceId, label: excerpt(label), subject: label,
            ...(options.nodeKey === undefined ? {} : { nodeKey: options.nodeKey }),
            ...(options.by === undefined ? {} : { by: options.by }),
            ...(options.round === undefined ? {} : { round: options.round }),
            ...(mismatched ? { speakerMatches: false } : {}),
            ...(options.evidenceKind === undefined ? {} : { evidenceKind: options.evidenceKind }),
        };
        if (utterance === undefined) {
            return { ...base, excerpt: empty, extraction: 'full-utterance',
                missing: utteranceId === '' ? 'not-recorded' : 'utterance-not-found' };
        }
        const content = utterance.content ?? '';
        if (options.quote !== undefined) {
            const found = options.quoteAt === undefined ? quoteAt(content, options.quote) : options.quoteAt(content, options.quote);
            const missing = options.marker === 'evidence' ? 'evidence-not-found' : 'quote-not-found';
            if (found === undefined)
                return { ...base, excerpt: empty, extraction: options.marker ?? 'full-utterance', missing };
            return { ...base, excerpt: found, extraction: options.marker ?? 'full-utterance',
                ...(found.truncated ? { quoteTruncated: true } : {}) };
        }
        if (options.marker !== undefined) {
            if (options.action !== undefined && options.action.trim() === '') {
                return { ...base, excerpt: empty, extraction: options.marker, missing: 'action-not-found' };
            }
            const marker = options.marker === 'next-action' ? '下一步建议' : '证据';
            const matched = blockAt(content, marker, options.action);
            if (matched === undefined)
                return { ...base, excerpt: empty, extraction: options.marker,
                    missing: options.marker === 'next-action' ? 'action-not-found' : 'evidence-not-found' };
            return { ...base, excerpt: matched, extraction: options.marker };
        }
        return { ...base, excerpt: excerpt(content), extraction: 'full-utterance' };
    }
    const claimSources = claims.map((claim) => {
        const utterance = utteranceBody(utterances, claim.utteranceId);
        const origin = utteranceOrigin('claim', claim.id, claim.utteranceId, claim.text, { by: claim.by, ...(utterance === undefined ? {} : { round: utterance.round, quote: claim.text, quoteAt: (content) => blockAt(content, '核心产出', content.trim()) }) });
        const source = joinOrigin(origin);
        const body = utteranceBody(utterances, claim.utteranceId)?.content;
        const actual = origin.missing === undefined ? body?.slice(origin.excerpt.span.left, origin.excerpt.span.right) : undefined;
        const round = utteranceBody(utterances, claim.utteranceId)?.round ?? claim.round ?? 0;
        return {
            id: source, ...origin, label: claim.text,
            round,
            ts: utteranceBody(utterances, claim.utteranceId)?.ts ?? claim.ts,
            key: `claim:${claim.by}:${round}`, claimId: claim.id,
            status: claim.utteranceId === '' ? 'missing-reference' : body === undefined ? 'utterance-not-found'
                : actual === undefined ? 'utterance-not-found' : normalizedText(actual) !== normalizedText(claim.text) ? 'truncated' : 'resolved',
        };
    });
    const reviewPositions = review === undefined ? [] : viewpointOrder(review);
    const dissent = [];
    const decided = claims.filter((c) => c.status === 'accepted').map(toBriefDecision);
    const rejected = claims.filter((c) => c.status === 'rejected').map(toBriefDecision);
    const parked = claims.filter((c) => c.status === 'parked').map(toBriefDecision);
    const open = claims.filter((c) => c.status === 'open').map(toBriefDecision);
    const tally = tallyClaims(claims);
    for (const { view: v, pass, state } of reviewPositions) {
        const speaker = utteranceBody(utterances, v.utteranceId);
        const source = utteranceOrigin('viewpoint', v.id, v.utteranceId, v.quote ?? v.content, {
            ...(v.quote === undefined
                ? speaker === undefined ? {} : {
                    quote: speaker.content ?? '',
                    quoteAt: (content) => excerpt(content),
                }
                : { quote: v.quote }),
            nodeKey: v.nodeKey, by: speaker?.nodeKey,
        });
        const { quoteTruncated: _quoteTruncated, ...keyedSource } = source;
        const sourceId = joinOrigin(keyedSource);
        const evidenceSource = v.evidence === undefined ? undefined : joinOrigin(utteranceOrigin('viewpoint', v.id, v.utteranceId, v.evidence.text, { nodeKey: v.nodeKey, by: speaker?.nodeKey, ...(pass === undefined ? {} : { round: pass }),
            ...(v.evidence.kind === 'repro' || v.evidence.kind === 'argument' ? { evidenceKind: v.evidence.kind } : {}),
            marker: 'evidence' }));
        const row = {
            id: v.id, content: v.content, by: v.nodeKey,
            ...(v.dimension ? { dimension: v.dimension } : {}),
            ...(v.evidence ? { evidence: v.evidence.text } : {}),
            status: state,
            ...(typeof v.utteranceId === 'string' && v.utteranceId !== '' ? { utteranceId: v.utteranceId } : {}),
            ...(pass === undefined ? {} : { reviewPass: pass }),
            ...(typeof v.quote === 'string' ? { quote: v.quote } : {}),
            ...(typeof v.rejectReason === 'string' ? { rejectReason: v.rejectReason } : {}),
            ...(v.status === undefined && (v.endorsed === true || v.endorsed === false) ? { endorsed: v.endorsed } : {}),
            source: sourceId, ...(evidenceSource === undefined ? {} : { evidenceSource }),
        };
        if (v.status === undefined && typeof v.endorsed !== 'boolean') {
            row.endorsement = 'not-recorded';
        }
        if (state === 'rejected' && (v.rejectReason ?? '') === '')
            continue;
        dissent.push(row);
    }
    const answered = meeting.decisions
        .filter((d) => d.status === 'resolved')
        .map((d) => ({
        question: d.question,
        chosen: d.chosen ?? '',
        ...(d.customAnswer ? { customAnswer: d.customAnswer } : {}),
    }));
    const caveats = [];
    if (review === undefined)
        caveats.push('没有评审记录不等于没有异议，也不等于没有分歧。');
    else
        caveats.push('未表态、已驳回或没有收集到观点，不等于异议已被反驳；无评审也不等于没有分歧。');
    if (open.length > 0)
        caveats.push(`还有 ${open.length} 条主张未裁决——未决不等于通过或拒绝。`);
    if (claims.length === 0)
        caveats.push('账本为空：没有登记可裁决的主张，不能把讨论内容当作已形成决定。');
    if (utterances.some((u) => u.kind === 'auto-capture')) {
        caveats.push('包含自动捕获的专家输出；自动捕获不等于已完成主张登记或裁决。');
    }
    const sourceCount = claims.filter((c) => c.utteranceId !== '').length;
    if (sourceCount > 0)
        caveats.push('带 utteranceId 的主张可回到 transcript.jsonl 按选区查原文；主张来源不等于已证实证据。主持人手工登记的主张没有这条自动来源。');
    const actionRows = nextActionsFrom(utterances);
    const actionOrigins = actionRows.map(({ utterance, text: action }, i) => {
        const origin = utteranceOrigin('action', `action-${i + 1}`, utterance.id, action, { action, by: utterance.nodeKey, round: utterance.round, marker: 'next-action' });
        joinOrigin(origin);
        return origin;
    });
    const evidenceCards = collectEvidenceCards(utterances);
    const evidenceOrigins = [];
    const evidenceCardsWithOrigins = evidenceCards.map((card, i) => {
        const utterance = card.utteranceId === undefined ? undefined : utterances.find((u) => u.id === card.utteranceId);
        const origin = utteranceOrigin('evidence-card', `evidence-${i + 1}`, card.utteranceId ?? '', card.evidence || card.claim, { ...(utterance === undefined ? {} : { by: utterance.nodeKey, round: utterance.round }),
            marker: 'evidence' });
        joinOrigin(origin);
        evidenceOrigins.push(origin);
        return card;
    });
    const sources = origins.map((origin, i) => {
        const utterance = utterances.find((u) => u.id === origin.utteranceId);
        const actor = origin.by ?? origin.nodeKey ?? '';
        const round = utterance?.round ?? origin.round ?? 0;
        return {
            id: `S${String(i + 1).padStart(3, '0')}`, ...origin, label: origin.subject.slice(0, SELECTION_LIMIT),
            ...(origin.quoteTruncated ? { truncated: true } : {}),
            round, ts: utterance?.ts ?? 0, key: `${origin.kind}:${actor}:${round}`,
        };
    });
    const sourceMap = sources.filter((s) => s.missing === undefined).map((s) => ({
        sourceId: s.id, key: s.key, kind: s.kind, recordId: s.recordId ?? '', utteranceId: s.utteranceId,
        text: utterances.find((u) => u.id === s.utteranceId).content.slice(s.excerpt.span.left, s.excerpt.span.right),
        left: s.excerpt.span.left, right: s.excerpt.span.right, truncated: s.excerpt.truncated,
        round: s.round, ts: s.ts,
    }));
    return {
        title: meeting.name,
        goal: meeting.goal,
        status: meeting.status,
        mode: meeting.mode,
        rounds: `${meeting.budget.usedRounds}/${meeting.budget.maxRounds}`,
        quotas: `${meeting.budget.usedTokens}/${meeting.budget.maxTokens}`,
        decided, rejected, parked, open, dissent, decisions: answered,
        nextActions: actionRows.map(({ text }) => text), actionOrigins, evidenceCards: evidenceCardsWithOrigins, evidenceOrigins,
        caveats,
        totalClaims: tally.total,
        sources, sourceMap, claimSources, reviewViewpoints: reviewPositions.map(({ view: v, pass }) => ({
            id: v.id, content: v.content, by: v.nodeKey, status: storedState(v, review),
            ...(v.dimension ? { dimension: v.dimension } : {}), ...(v.evidence?.text ? { evidence: v.evidence.text } : {}),
            ...(typeof v.utteranceId === 'string' && v.utteranceId !== '' ? { utteranceId: v.utteranceId } : {}),
            ...(pass === undefined ? {} : { reviewPass: pass }),
            ...(v.status === undefined && typeof v.endorsed === 'boolean' ? { endorsed: v.endorsed } : {}),
            ...(typeof v.quote === 'string' ? { quote: v.quote } : {}),
            ...(typeof v.rejectReason === 'string' ? { rejectReason: v.rejectReason } : {}),
        })),
        ...(review === undefined ? {} : { review: { status: review.status,
                ...(recordedPass(review.reviewPass) === undefined ? {} : { reviewPass: review.reviewPass }),
                viewpointCount: review.viewpoints.length } }),
    };
}
function mdCell(text) {
    return text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();
}
function mdOneLine(text) {
    return text.replace(/\s+/g, ' ').trim();
}
function originFor(brief, id) {
    return id === undefined ? undefined : brief.sources.find((source) => source.id === id);
}
function sourceNote(source) {
    const meta = [source.by ?? source.nodeKey, source.round > 0 ? `会中第 ${source.round} 轮` : ''].filter(Boolean).join(' · ');
    return `${source.id}${meta ? `（${meta}）` : ''}`;
}
function sourceExcerpt(source, indent) {
    if (source.missing !== undefined || source.excerpt.text === '') {
        const why = source.utteranceId === '' ? '来源 ID 未记录' : source.missing === 'quote-not-found'
            ? '引文无法在本次转录中逐字核对' : source.missing === 'utterance-not-found'
            ? '本次转录中找不到该发言'
            : source.missing === 'action-not-found' ? '发言中找不到行动条目（可能为多行动作来源）'
                : source.missing === 'evidence-not-found' ? '发言中没有该证据块的逐字原文'
                    : '该内容的原文位置未找到';
        return [`${indent}- 原话缺失（${why}）：${source.utteranceId === '' ? '未记录 utteranceId' : `utteranceId: ${mdOneLine(source.utteranceId)}`}；不补写引文。`];
    }
    const first = `> ${mdOneLine(source.excerpt.text)}${source.excerpt.truncated ? ' …（摘录）/（截断）' : ''}`;
    const more = source.excerpt.truncated
        ? `${indent}  - 定位：[${source.excerpt.span.left}, ${source.excerpt.span.right})，查看原转录完整片段。`
        : '';
    return [`${indent}${first}`, ...(more ? [more] : []), ...(source.speakerMatches === false
            ? [`${indent}- 此来源的发言节点（${mdOneLine(source.by ?? '未记录')}）与记录者 ${mdOneLine(source.nodeKey ?? '未记录')} 不同；保留来源，不认定为节点原话。`] : [])];
}
/** 渲染一页式 Markdown 报告（用于导出与对话展示）。 */
export function renderDecisionBrief(brief) {
    const out = [];
    out.push(`# 决策收口报告 · ${brief.title}`, '');
    out.push(`- **议题**：${brief.goal.trim() === '' ? '（未记录）' : brief.goal.trim()}`);
    out.push(`- **状态**：${brief.status}（${brief.mode}）`);
    out.push(`- **用量**：${brief.rounds} 条活动 · ${brief.quotas} 发言文本估算（不是真实花费）`, '');
    out.push('## 最终决定', '');
    if (brief.decided.length === 0) {
        out.push('（没有已采纳的主张——尚未形成结论）', '');
    }
    else {
        out.push('| 决定 | 提出/来源 | 裁决者 | 依据 |', '| --- | --- | --- | --- |');
        for (const item of brief.decided) {
            const claim = brief.claimSources.find((c) => c.claimId === item.claimId);
            const source = claim?.utteranceId ? `${sourceNote(claim)} · utteranceId: ${claim.utteranceId}` : `${item.claimId} · 来源未记录`;
            out.push(`| ${mdCell(item.text)} | ${mdCell(source)} | ${mdCell(item.decidedBy ?? '未记录')} | ${mdCell(item.reason ?? '未记录')} |`);
        }
        out.push('');
    }
    out.push('## 未决 / 待办', '');
    if (brief.open.length === 0)
        out.push('（没有未裁决主张）', '');
    else {
        out.push('| 主张 | 状态 | 来源 |', '| --- | --- | --- |');
        for (const item of brief.open) {
            const claim = brief.claimSources.find((c) => c.claimId === item.claimId);
            const from = claim?.utteranceId ? `${sourceNote(claim)} · utteranceId: ${claim.utteranceId}` : `${item.claimId} · 来源未记录`;
            out.push(`| ${mdCell(item.text)} | 未决 | ${mdCell(from)} |`);
        }
        out.push('');
    }
    out.push('## 已驳回 / 已搁置', '');
    const rest = [...brief.rejected, ...brief.parked];
    if (rest.length === 0)
        out.push('（无）', '');
    else {
        out.push('| 主张 | 去向 | 裁决者 | 理由 |', '| --- | --- | --- | --- |');
        for (const item of rest)
            out.push(`| ${mdCell(item.text)} | ${item.statusLabel} | ${mdCell(item.decidedBy ?? '未记录')} | ${mdCell(item.reason ?? '未记录')} |`);
        out.push('');
    }
    if (brief.decisions.length > 0) {
        out.push('## 人类决策卡', '');
        for (const d of brief.decisions)
            out.push(`- **${d.question}** → ${d.chosen}${d.customAnswer ? `（自定义：${d.customAnswer}）` : ''}`);
        out.push('');
    }
    out.push('## 分歧导航 / 评审原话', '');
    if (brief.review === undefined)
        out.push('- 没有评审记录，不等于没有异议或没有分歧。');
    else if (brief.dissent.length === 0)
        out.push('- 没有收集到评审观点，不等于没有异议或没有分歧。');
    else {
        for (const v of brief.dissent) {
            const label = v.status === 'endorsed' ? '已认定' : v.status === 'rejected' ? '已驳回'
                : v.status === 'pending' && v.endorsement !== 'not-recorded' ? '未回应'
                    : v.endorsement === 'not-recorded' ? '未记录认定' : '未表态';
            const source = originFor(brief, v.source);
            const reference = source ? ` · ${sourceNote(source)}` : '';
            out.push(`- **[${label}]** ${mdOneLine(v.content)} — ${mdOneLine(v.by)}${v.dimension ? `（${mdOneLine(v.dimension)}）` : ''}${reference}${v.reviewPass === undefined ? ' · 评审轮次未记录' : ` · 评审第 ${v.reviewPass} 轮`}`);
            if (source?.excerpt.truncated)
                out.push(`  - 原话定位：${source.utteranceId} · [${source.excerpt.span.left}, ${source.excerpt.span.right})`);
            if (v.quote !== undefined)
                out.push(`  - 记录引文：${mdOneLine(v.quote)}`);
            if (v.rejectReason)
                out.push(`  - 驳回理由：${mdOneLine(v.rejectReason)}`);
            if (source)
                out.push(...sourceExcerpt(source, '  '));
            if (v.evidence) {
                const evidence = originFor(brief, v.evidenceSource);
                out.push(`  - 评审证据（${v.evidence && evidence?.evidenceKind === 'repro' ? '可复现步骤' : '论证链'}${evidence ? ` · ${evidence.id}` : ''}）：${mdOneLine(v.evidence)}`);
                if (evidence && evidence.missing === undefined)
                    out.push(...sourceExcerpt(evidence, '    '));
            }
        }
        out.push('');
    }
    out.push('## 下一步行动', '');
    if (brief.nextActions.length === 0)
        out.push('（发言里没有 [下一步建议] 标记；请主持人补充负责人和完成标准）', '');
    else
        for (const [i, action] of brief.nextActions.entries()) {
            const origin = brief.actionOrigins[i];
            const source = origin && origin.missing === undefined ? brief.sources.find((s) => s.kind === origin.kind && s.recordId === origin.recordId) : undefined;
            out.push(`- ${mdOneLine(action)}${source ? ` · ${source.id} · ${source.utteranceId}` : origin?.missing !== undefined ? ' · 原文位置缺失' : ''}`);
            if (source?.excerpt.truncated)
                out.push(`  - 原话定位：${source.utteranceId} · [${source.excerpt.span.left}, ${source.excerpt.span.right})`);
        }
    out.push('');
    out.push('## 证据卡', '');
    const withEvidence = brief.evidenceCards.filter((card) => !card.missingEvidence);
    const withoutEvidence = brief.evidenceCards.length - withEvidence.length;
    if (brief.evidenceCards.length === 0)
        out.push('（没有按 [证据] 标记记录的结论；模型自述的思考路径不作为可核查凭据）', '');
    else {
        for (const card of brief.evidenceCards) {
            const origin = brief.evidenceOrigins[brief.evidenceCards.indexOf(card)];
            const source = origin && origin.missing === undefined ? brief.sources.find((s) => s.kind === origin.kind && s.recordId === origin.recordId) : undefined;
            const ref = source ? ` · ${source.id} · ${source.utteranceId}` : origin?.missing ? ' · 原文位置缺失' : '';
            if (card.missingEvidence) {
                out.push(`- **${mdOneLine(card.claim)}**${ref}`, '  - 未附可核查证据（仅自述）。');
                continue;
            }
            out.push(`- **${mdOneLine(card.claim)}**`, `  - 证据：${card.evidence}`);
            if (ref)
                out.push(`  - 来源：${ref.slice(3)}`);
            if (source?.excerpt.truncated)
                out.push(`  - 原话定位：${source.utteranceId} · [${source.excerpt.span.left}, ${source.excerpt.span.right})`);
            if (source)
                out.push(...sourceExcerpt(source, '    '));
            if (card.assumptions.length > 0)
                out.push(`  - 假设：${card.assumptions.join('；')}`);
            if (card.falsifiers.length > 0)
                out.push(`  - 可推翻条件：${card.falsifiers.join('；')}`);
        }
        out.push('');
    }
    out.push('## 原话索引', '');
    if (brief.sources.length === 0)
        out.push('（没有登记可定位的来源。）');
    for (const src of brief.sources) {
        out.push(`- **${src.id}** · ${src.kind} · ${mdOneLine(src.utteranceId || '未记录 utteranceId')}${src.missing === undefined ? '' : ` · 原话缺失（${src.missing}）`}`);
        out.push(...sourceExcerpt(src, '  '));
    }
    out.push('', '## 阅读边界', '');
    for (const c of brief.caveats)
        out.push(`- ${c}`);
    if (brief.caveats.length === 0)
        out.push('- 无额外提醒');
    out.push('', '---', '_本报告只整理账本/决策卡/评审中已记录的事实；模型自述的思考路径不等于可验证证据。_');
    return out.join('\n');
}