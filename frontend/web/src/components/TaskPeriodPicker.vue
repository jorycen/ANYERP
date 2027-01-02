<template>
  <el-select v-model="type" style="width:110px" @change="switchType">
    <el-option v-for="(label,id) in labels" :key="id" :label="label" :value="id"/>
  </el-select>
  <el-date-picker v-if="type!=='current'" :key="type" v-model="date" :clearable="false"
    :type="type==='custom'?'daterange':type==='month'?'month':type==='year'?'year':'date'"
    :value-format="type==='month'?'YYYY-MM':type==='year'?'YYYY':'YYYY-MM-DD'"
    start-placeholder="开始日期" end-placeholder="结束日期" @change="resolve"/>
  <el-tag v-if="type==='week'||type==='quarter'">{{ range }}</el-tag>
</template>
<script setup>
import { ref, watch, nextTick } from 'vue'
import api from '../api'
const props=defineProps({modelValue:String,report:Boolean})
const emit=defineEmits(['update:modelValue','change'])
const labels={...(props.report?{current:'当前全部'}:{}),week:'周度',month:'月度',quarter:'季度',year:'年度',custom:'自定义'}
const range=ref('')
const type=ref('month'),date=ref('')
let request=0
async function sync(key){
  if(!key)return
  if(key.startsWith('Y')){type.value='year';date.value=key.slice(1);return}
  if(key==='current'){type.value='current';return}
  type.value=key.startsWith('W')?'week':key.startsWith('C')?'custom':key.includes('-Q')?'quarter':'month'
  if(type.value==='week'||type.value==='quarter'){
    const id=++request
    const {data}=await api.resolveTaskPeriod({key})
    if(id!==request)return
    range.value=data.from+' 至 '+data.to
    date.value=data.from
  }else date.value=type.value==='custom'?key.slice(1).split('~'):key
}
watch(()=>props.modelValue,sync,{immediate:true})
function switchType(){
  date.value=null
  resolve()
}
async function resolve(){
  const id=++request
  const [from,to]=Array.isArray(date.value)?date.value:[date.value]
  try {
    const {data}=type.value==='current'?{data:{key:'current'}}:await api.resolveTaskPeriod({type:type.value,from:from||undefined,to})
    if(id!==request)return
    if(data.key===props.modelValue)await sync(data.key)
    emit('update:modelValue',data.key)
    await nextTick()
    emit('change',data.key)
  }catch{if(id===request)sync(props.modelValue)}
}
</script>
