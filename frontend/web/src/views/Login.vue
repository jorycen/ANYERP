<template>
  <div class="login-container">
    <section class="brand-panel">
      <div class="brand-content">
        <div class="brand-name">
          <span class="brand-logo-tile"><img src="/brand/aino-cloud-logo.jpg" alt="艾诺云标志"></span>
          <div class="brand-system-name"><strong>艾诺云</strong><small>ANY-ERP 连锁经营管理平台</small></div>
        </div>
        <div class="brand-message">
          <p class="brand-kicker">连锁经营管理平台</p>
          <h1>让门店经营数据<br>清晰、准确、可追溯</h1>

        </div>
        <div class="brand-points">
          <span>多门店协同</span>
          <span>业务全流程</span>
          <span>数据实时可查</span>
        </div>
      </div>
      <div class="brand-glow glow-one"></div>
      <div class="brand-glow glow-two"></div>
    </section>

    <section class="login-panel">
      <div class="login-box">
        <img class="company-wordmark" src="/brand/aino-cloud-wordmark.png" alt="成都艾诺云科技有限公司">
        <div class="login-header">
          <p>欢迎回来</p>
          <h2>登录 ANY-ERP</h2>

        </div>
        <el-form ref="formRef" :model="form" :rules="rules" class="login-form" label-position="top">
          <el-form-item prop="phone" label="手机号">
            <el-input v-model="form.phone" placeholder="请输入手机号" size="large" :prefix-icon="User" autocomplete="username" />
          </el-form-item>
          <el-form-item prop="password" label="密码">
            <el-input v-model="form.password" type="password" show-password placeholder="请输入密码" size="large" :prefix-icon="Lock" autocomplete="current-password" @keyup.enter="handleLogin" />
          </el-form-item>
          <el-form-item class="login-action">
            <el-button type="primary" size="large" :loading="loading" class="login-button" @click="handleLogin">登录系统</el-button>
          </el-form-item>
        </el-form>
        <p class="login-support">账号或权限问题请联系系统管理员</p>
      </div>
    </section>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { User, Lock } from '@element-plus/icons-vue'
import api from '../api'

const router = useRouter()
const formRef = ref(null)
const loading = ref(false)

const form = reactive({
  phone: '',
  password: ''
})

onMounted(() => {
  localStorage.removeItem('token')
  localStorage.removeItem('userInfo')
})

const rules = {
  phone: [{ required: true, message: '请输入手机号', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }]
}

const handleLogin = async () => {
  const valid = await formRef.value.validate().catch(() => false)
  if (!valid) return

  loading.value = true
  try {
    const res = await api.login(form)
    if (res.code === 0 && res.data) {
      localStorage.setItem('token', res.data.token)
      localStorage.setItem('userInfo', JSON.stringify(res.data.userInfo))
      ElMessage.success('登录成功')
      router.push('/')
    } else {
      ElMessage.error(res.message || '登录失败')
    }
  } catch (err) {
    ElMessage.error(err.response?.data?.message || err.message || '登录失败')
  } finally {
    loading.value = false
  }
}
</script>

<style scoped>
.login-container {
  width: 100%;
  height: 100vh; overflow: auto;
  display: flex;
  background: #fff;
}

.brand-panel {
  position: relative;
  display: flex;
  flex: 0 0 47.2973%;
  min-width: 0;
  overflow: hidden;
  color: #fff;
  background: var(--erp-text);
}

.brand-content {
  position: relative;
  z-index: 2;
  display: flex;
  width: 80%;
  min-height: 100%;
  margin: 0 auto;
  padding: clamp(32px, 7vh, 68px) 0;
  flex-direction: column;
}

.brand-name { display: flex; align-items: center; gap: 13px; }
.brand-logo-tile { display: inline-flex; width: 46px; height: 46px; align-items: center; justify-content: center; overflow: hidden; border-radius: 6px; background: #fff;  }
.brand-logo-tile img { width: 44px; height: 44px; object-fit: contain; }
.brand-system-name { display: flex; flex-direction: column; }
.brand-system-name strong { color: #fff; font-size: 23px; font-weight: 600; letter-spacing: .04em; }
.brand-system-name small { margin-top: 3px; color: #a9b9d2; font-size: 11px; letter-spacing: .03em; }
.brand-message { margin: auto 0; padding-bottom: 14vh; }
.brand-kicker { margin-bottom: 18px; color: #91d2ee; font-size: 18px; font-weight: 600; letter-spacing: .12em; }
.brand-message h1 { max-width: 620px; margin: 0; font-size: clamp(30px, 3.04vw, 45px); font-weight: 600; line-height: 1.44; }
.brand-description { max-width: 550px; margin-top: 26px; color: #cbd5e1; font-size: 17px; line-height: 1.8; }
.brand-points { display: flex; flex-wrap: wrap; gap: 10px; }
.brand-points span { color: #dbeafe; font-size: 15px; }
.brand-points span + span::before { content: "/"; margin-right: 10px; color: #91d2ee; }
.brand-glow { position: absolute; inset: 0; pointer-events: none; }
.glow-one {
  background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 800 600'%3E%3Cpath d='M0 490L190 420L350 455L625 260L800 310M0 520L190 450L350 485L625 290L800 340M0 550L190 480L350 515L625 320L800 370' stroke='%23466780' fill='none'/%3E%3C/svg%3E") center bottom / 100% auto no-repeat;
}

.login-panel {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  justify-content: center;
  padding: 48px;
  background: #fff;
}

.login-box {
  width: 100%;
  max-width: 380px;
}

.company-wordmark { display: block; width: min(100%, 220px); height: auto; margin: 0 0 20px; }

.login-header {
  display: flex; align-items: baseline; flex-wrap: wrap; gap: 8px 16px; margin-bottom: 28px;
}

.login-header p { order: 1; margin-left: auto; color: var(--erp-primary); font-size: 13px; font-weight: 650; }
.login-header h2 { margin: 0; color: var(--erp-text); font-size: 32px; font-weight: 600; letter-spacing: -.025em; }
.login-header span { display: block; margin-top: 10px; color: #667085; font-size: 14px; }

.login-form :deep(.el-form-item) { margin-bottom: 22px; }
.login-form :deep(.el-form-item__label) { padding-bottom: 8px; color: var(--erp-text); font-size: 15px; font-weight: 600; }
.login-form :deep(.el-input__wrapper) { min-height: 46px; padding-inline: 13px; border-radius: 4px; }
.login-action { margin-top: 38px; margin-bottom: 0 !important; }

.login-button {
  width: 100%;
  height: 46px;
  border-radius: 4px;
  font-size: 15px;
  font-weight: 600;
}

.login-support { margin-top: 26px; color: #52687a; text-align: left; font-size: 13px; }

@media (min-height: 800px) and (min-width: 901px) { .login-panel { padding-bottom: 108px; } }
@media (max-width: 1100px) {
  .brand-panel { min-width: 0; }
  .login-panel { min-width: 0; padding: 40px; }
}

@media (max-width: 900px) {
  .login-container { min-width: 0; }
  .brand-panel { display: none; }
  .login-panel { min-width: 0; padding: 28px; background: #f4f6fa; }
  .login-box { padding: 30px 26px; border: 1px solid #e4e7ec; border-radius: 14px; background: #fff; box-shadow: 0 12px 30px rgba(16, 24, 40, .08); }
  .company-wordmark { width: min(100%, 300px); margin-bottom: 28px; }
}
</style>
