import React from 'react';
import { widgetStrings, type Language } from '../../lib/i18n';
import { FlexWidget, ImageWidget, ListWidget, TextWidget } from 'react-native-android-widget';

export type AndroidWidgetItem = { id: string; title: string; time: string; duration?: string; kind: string; priority?: number; sourceColor?: string };
export type AndroidTodayWidgetProps = { items: AndroidWidgetItem[]; language?: Language; backgroundColor?: string; textColor?: string; buttonBackgroundColor?: string; buttonTextColor?: string; transparentUnusedSpace?: boolean; density?: 'comfortable'|'balanced'|'compact'; borderColor?:string; surfaceColor?:string; activeAction?:string|null };
const BG = '#F1F4FF'; const INK = '#172033'; const PRIMARY = '#6658D3'; const BORDER = '#C8CEDA';
const uri=(action:string,id:string)=>`flowos://today?widgetAction=${action}&id=${encodeURIComponent(id)}`;
import { wrapTodayWidgetTitle } from '../../lib/todayWidgetLayout';
function itemHeight(item:AndroidWidgetItem,density:'comfortable'|'balanced'|'compact'='balanced'){
  const compact=density==='compact',comfortable=density==='comfortable';
  const titleLineHeight=compact?15:comfortable?19:17;
  // Keep identical top and bottom spacing for every card; only title wrapping
  // changes the content height. This matches the rendered paddingVertical below.
  const verticalPadding=4;
  // Character estimates are calibrated to the actual text column width after the
  // priority badge and action buttons. Avoid counting a second line when the
  // rendered title still fits on one line, which creates excess vertical space.
  const maxTitleChars=compact? (item.priority?30:33) : comfortable? (item.priority?23:26) : (item.priority?25:28);
  const titleLineCount=wrapTodayWidgetTitle(item.title,maxTitleChars).length;
  const timeHeight=item.time?10:0;
  const durationHeight=item.duration?10:0;
  const textHeight=titleLineCount*titleLineHeight+timeHeight+durationHeight;
  // Only wrapped title lines change the content height. Top/bottom padding
  // stays identical for every card at the selected density.
  return Math.max(28,textHeight)+verticalPadding*2+2;
}
export function TodayWidget({ items, language='it', backgroundColor=BG, textColor=INK, buttonBackgroundColor=PRIMARY, buttonTextColor='#FFFFFF', transparentUnusedSpace=true, density='balanced', borderColor=BORDER, surfaceColor='#F3F4F7',activeAction=null }: AndroidTodayWidgetProps) {
  const labels=widgetStrings(language);
  return <FlexWidget style={{ width:'match_parent', height:'match_parent', padding:10, backgroundColor:transparentUnusedSpace?'rgba(0, 0, 0, 0)':backgroundColor as any, borderRadius:20, flexDirection:'column' }} clickAction="OPEN_TODAY" accessibilityLabel={labels.today}>
    <FlexWidget style={{ width:'match_parent', height:34, flexDirection:'row', justifyContent:'space-between', alignItems:'center', paddingHorizontal:6, paddingBottom:5, backgroundColor:activeAction==='today'?buttonBackgroundColor as any:backgroundColor as any, borderRadius:12 }}>
      <FlexWidget style={{ flexDirection:'row', alignItems:'center', flex:1 }}><ImageWidget image={require("../../assets/flowos-app-icon-512-store.png")} imageWidth={26} imageHeight={26} style={{ width:26, height:26, marginRight:7 }} radius={7} resizeMode="contain" /><TextWidget text={labels.today} style={{ fontSize:19, fontWeight:'bold', color:activeAction==='today'?buttonTextColor as any:textColor as any,marginRight:5 }}/><TextWidget text={`${items.length}`} style={{ fontSize:10,fontWeight:'bold',color:textColor as any }}/><TextWidget text={activeAction?.startsWith('complete:')?'✓':activeAction?.startsWith('postpone:')?'+1':''} style={{fontSize:10,fontWeight:'bold',color:buttonTextColor as any,backgroundColor:buttonBackgroundColor as any,borderRadius:8,paddingHorizontal:4}}/></FlexWidget>
      <FlexWidget style={{ flexDirection:'row', alignItems:'center' }}>
        <FlexWidget style={{ width:30, height:26, marginRight:4, borderRadius:13, backgroundColor:activeAction==='sync'?buttonTextColor as any:buttonBackgroundColor as any,borderWidth:activeAction==='sync'?2:0,borderColor:buttonBackgroundColor as any,justifyContent:'center',alignItems:'center' }} clickAction="SYNC_GOOGLE" accessibilityLabel={labels.sync}><TextWidget text="↻" style={{ fontSize:18, fontWeight:'bold', color:activeAction==='sync'?buttonBackgroundColor as any:buttonTextColor as any }}/></FlexWidget>
        <FlexWidget style={{ width:30, height:26, marginRight:4, borderRadius:13, backgroundColor:activeAction==='voice'?buttonTextColor as any:buttonBackgroundColor as any,borderWidth:activeAction==='voice'?2:0,borderColor:buttonBackgroundColor as any,justifyContent:'center',alignItems:'center' }} clickAction="OPEN_VOICE" accessibilityLabel={labels.voice}><TextWidget text="🎙" style={{ fontSize:13, fontWeight:'bold', color:activeAction==='voice'?buttonBackgroundColor as any:buttonTextColor as any }}/></FlexWidget>
        <FlexWidget style={{ width:30, height:26, paddingHorizontal:0, borderRadius:13, backgroundColor:activeAction==='add'?buttonTextColor as any:buttonBackgroundColor as any,borderWidth:activeAction==='add'?2:0,borderColor:buttonBackgroundColor as any,justifyContent:'center',alignItems:'center' }} clickAction="OPEN_CAPTURE"><TextWidget text="+" style={{ fontSize:20, fontWeight:'bold', color:activeAction==='add'?buttonBackgroundColor as any:buttonTextColor as any }}/></FlexWidget>
      </FlexWidget>
    </FlexWidget>
    <ListWidget style={{ width:'match_parent', height:'match_parent', backgroundColor:transparentUnusedSpace?'rgba(0, 0, 0, 0)':backgroundColor as any }}>
      {items.map((item)=>{return <FlexWidget key={item.id} style={{ width:'match_parent', height:itemHeight(item,density), marginVertical:0, paddingHorizontal:8, paddingVertical:4, borderRadius:11, borderWidth:1, borderColor:borderColor as any, backgroundColor:(item.sourceColor??surfaceColor) as any, flexDirection:'row', alignItems:'center' }}>
        <FlexWidget style={{ width:0, flex:1, flexDirection:'row', alignItems:'center' }} clickAction="OPEN_URI" clickActionData={{ uri:uri('manage',item.id) }}>
          {item.priority ? <TextWidget text={String(item.priority)} style={{ width:18, fontSize:10, lineHeight:15, fontWeight:'bold', color:PRIMARY }} /> : null}
          <FlexWidget style={{ flex:1, flexDirection:'column', justifyContent:'center' }}>
            <TextWidget text={item.title} style={{ width:'match_parent', fontSize:density==='compact'?11:density==='comfortable'?13:12, lineHeight:density==='compact'?15:density==='comfortable'?19:17, fontWeight:'bold', color:textColor as any }}/>
            {item.time ? <TextWidget text={item.time} style={{ fontSize:8, lineHeight:10, color:textColor as any }} /> : null}
            {item.duration ? <TextWidget text={item.duration} style={{ fontSize:8, lineHeight:10, color:textColor as any }} /> : null}
          </FlexWidget>
        </FlexWidget>
        <FlexWidget style={{ width:28, height:28, marginLeft:5, borderRadius:9, backgroundColor:activeAction===`postpone:${item.id}`?buttonTextColor as any:buttonBackgroundColor as any,borderWidth:activeAction===`postpone:${item.id}`?2:0,borderColor:buttonBackgroundColor as any,justifyContent:'center',alignItems:'center' }} clickAction="POSTPONE" clickActionData={{ id:item.id }}><TextWidget text={language==='it'?'+1g':language==='fr'?'+1j':'+1d'} style={{ fontSize:9, fontWeight:'bold', color:activeAction===`postpone:${item.id}`?buttonBackgroundColor as any:buttonTextColor as any }}/></FlexWidget>
        <FlexWidget style={{ width:30, height:28, marginLeft:4, borderRadius:9, backgroundColor:activeAction===`complete:${item.id}`?buttonTextColor as any:buttonBackgroundColor as any,borderWidth:activeAction===`complete:${item.id}`?2:0,borderColor:buttonBackgroundColor as any,justifyContent:'center',alignItems:'center' }} clickAction="COMPLETE" clickActionData={{ id:item.id }}><TextWidget text="✓" style={{ fontSize:17, fontWeight:'bold', color:buttonTextColor as any }}/></FlexWidget>
      </FlexWidget>})}
      <FlexWidget style={{ width:'match_parent',height:20 }}/>
    </ListWidget>
  </FlexWidget>;
}
