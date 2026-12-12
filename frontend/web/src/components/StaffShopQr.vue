<template>
  <div>
    <el-input v-model="member" placeholder="可选填会员编号，默认匹配已验证手机号" maxlength="32" />
    <el-button link type="primary" @click="save(undefined, true)">保存员工会员关联</el-button>
    <el-image v-if="url" :src="url" style="width: 88px; height: 88px" fit="contain" />
    <el-upload :show-file-list="false" :auto-upload="false" accept="image/*" :on-change="upload"
      ><el-button :loading="busy">上传并保存企业微信二维码</el-button></el-upload
    >
    <el-button v-if="url" link @click="save('')">移除并使用公司客服</el-button>
    <p v-if="error">{{ error }}</p>
  </div>
</template>
<script setup>
import { ref, onMounted } from 'vue';
import api, { customerOpsRequest as request } from '../api';
const props = defineProps({ staff: String });
const member = ref(''),
  busy = ref(false),
  url = ref(''),
  error = ref('');
async function save(image, bind = false) {
  try {
    const r = await request(image === undefined && !bind ? 'get' : 'post', '/shop/qr', {
      staff: props.staff,
      image,
      member: member.value,
    });
    url.value = r.url;
    member.value = r.member || '';
    error.value = bind || image !== undefined ? '已保存' : '';
  } catch (e) {
    error.value = e.message;
  }
}
async function upload(file) {
  busy.value = true;
  try {
    await save((await api.uploadFile(file.raw, 'shop')).data.fileId);
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
onMounted(() => save());
</script>
