// The self-contained bundle has no runtime dependency on local fonts, a browser
// or network access. Only the renderer builds document nodes. All report fields
// are text, except for http(s) links accepted by the shared citation index.
import pdfMake from 'pdfmake/build/pdfmake.min.js';
import fonts from 'pdfmake/build/vfs_fonts.js';
import { evidenceIndex, discoveryNotes } from './research.mjs';
import { photoStatus } from './photos.mjs';
import { visualLeads } from './sources.mjs';

pdfMake.addVirtualFileSystem(fonts);
pdfMake.setUrlAccessPolicy(() => false);

const ink = '#22211F', accent = '#993C25', grey = '#585651';
const width = 503;
const clean = value => typeof value === 'string'
  ? value.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu,' ').trim() : '';
const pad = n => String(n).padStart(2,'0');
const rule = () => ({ canvas:[{ type:'line', x1:0, y1:0, x2:width, y2:0, lineWidth:0.65, lineColor:ink }] });
const small = { fontSize:8.5, color:grey, characterSpacing:0.7 };
const text = (value,style = {}) => ({ text:clean(value), ...style });
const compact = (stack, chars) => ({ stack, unbreakable:chars < 720 });
const number = n => ({ text:'[' + n + ']  ', bold:true, color:accent });

function document(report) {
  if (typeof report.summary !== 'string' || !report.summary.trim()) throw new Error('Empty report');
  const { findings,citations } = evidenceIndex(report.chat ? [] : report.claims);
  const title = clean(report.question) || (report.chat ? 'Диалог' : 'Исследование');
  const date = clean(report.date);
  const type = report.chat ? 'ДИАЛОГ  /  БЕЗ ВЕБ-ПРОВЕРКИ' : 'РЕДАКЦИОННЫЙ ОТЧЁТ';
  const content = [
    text(title,{fontSize:title.length > 200 ? 16 : 23, lineHeight:1.04, bold:true, margin:[0,0,0,14]}),
    text(report.summary,{fontSize:12.4,lineHeight:1.25,margin:[0,0,0,4]})
  ];
  let section = 0;
  function heading(name) {
    content.push({ text:[{ text:pad(++section) + '     ',color:accent },name], headlineLevel:1,
      fontSize:12.8,bold:true,margin:[0,15,0,7] });
  }
  function notes(name,items) {
    const paragraphs = (items ?? []).map(clean).filter(Boolean);
    if (!paragraphs.length) return;
    heading(name);
    for (const paragraph of paragraphs) content.push({columns:[
      text('—',{width:20,color:accent}),text(paragraph,{width:'*'})
    ],margin:[0,0,0,5]});
  }
  if (report.changed && report.delta) {
    heading('Что изменилось');
    content.push(text(report.delta));
  }
  const visual = visualLeads(report.visual);
  if (visual) {
    content.push(text(photoStatus(visual),{fontSize:10.1,color:grey}));
  }
  if (findings.length) {
    heading('Что подтверждают источники');
    for (const item of findings) {
      const claim = clean(item.claim), quote = clean(item.quote);
      const stack = [{text:[number(item.number),claim],bold:true,margin:[0,0,0,4]}];
      if (quote) stack.push(text('«' + quote + '»',{italics:true,color:grey,fontSize:10.1,margin:[20,0,0,8]}));
      content.push(compact(stack,claim.length + quote.length));
    }
  }
  notes('Открытые вопросы',report.gaps);
  notes('Аргументы',report.reviews?.researcher);
  notes('Возражения',report.reviews?.skeptic);
  notes('Методология',report.reviews?.method);
  if (citations.size) {
    heading('Источники');
    for (const [url,source] of citations) {
      const label = clean(source.label);
      if(source.upload) {
        content.push(text('['+source.number+'] '+label),text('SHA-256 файла · '+url.slice(11),small));
        continue;
      }
      const address = url.length <= 82 ? url : new URL(url).hostname + '  /  Открыть публикацию';
      content.push(compact([
        { text:[number(source.number),label],bold:true,fontSize:10.4 },
        text(address,{link:url,color:accent,decoration:'underline',fontSize:9.1,margin:[20,2,0,7]})
      ],label.length+address.length));
    }
  }
  if (visual?.matches.length) {
    heading('Страницы для визуальной сверки');
    content.push(text('Сходство само по себе не подтверждает авторство.',{fontSize:10.1,color:grey}));
    for (const {title,url} of visual.matches) {
      content.push(text(title,{link:url,color:accent,decoration:'underline',margin:[0,5,0,0]}));
    }
  }
  notes('Поисковые запросы',report.queries);
  notes('Как собраны материалы',discoveryNotes(report.discovery));
  return {
    info:{title:'Ресерчер',author:'Ресерчер'}, pageSize:'A4',pageMargins:[46,76,46,63],
    defaultStyle:{font:'Roboto',fontSize:10.8,lineHeight:1.22,color:ink},
    header:() => ({margin:[46,30,46,0],stack:[
      {columns:[text('Ресерчер',{bold:true,fontSize:14}),text(type,{...small,width:'auto',margin:[0,4,0,0]})],margin:[0,0,0,7]},rule()
    ]}),
    footer:(page,pages) => ({margin:[46,8,46,0],stack:[rule(),{
      columns:[text(date ? 'ДАТА ПОИСКА   /   '+date : 'РЕСЕРЧЕР',small),
        text(pad(page)+'   /   '+pad(pages),{...small,bold:true,alignment:'right'})],margin:[0,8,0,0]
    }]}),
    pageBreakBefore:(node,layout) => node.headlineLevel === 1 && !layout.getFollowingNodesOnPage().length,
    content
  };
}

try {
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) input += chunk;
  const report = JSON.parse(input);
  const bytes = await pdfMake.createPdf(document(report)).getBuffer();
  process.stdout.write(Buffer.from(bytes));
} catch {
  process.exitCode = 1;
}
