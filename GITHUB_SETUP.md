# GitHub 仓库设置指南

本指南将帮助您将本地项目上传到 GitHub，实现代码的云端备份和版本管理。

## 📋 前提条件

1. **GitHub 账号**：如果还没有，请前往 [github.com](https://github.com) 注册
2. **Git 已安装**：项目已配置好本地 Git 仓库
3. **Git 用户信息已配置**（首次使用需要）：
   ```bash
   git config --global user.name "你的名字"
   git config --global user.email "你的邮箱@example.com"
   ```

## 🚀 快速上传步骤

### 步骤 1：在 GitHub 上创建新仓库

1. 登录 [GitHub](https://github.com)
2. 点击右上角的 **"+"** 按钮，选择 **"New repository"**
3. 填写仓库信息：
   - **Repository name**：`antig-fina2`（或其他名称）
   - **Description**（可选）：个人跨市场财务汇总 Dashboard
   - **Public/Private**：根据需要选择公开或私有
   - ⚠️ **重要**：不要勾选 "Initialize this repository with a README"（因为本地已有文件）
4. 点击 **"Create repository"** 按钮

### 步骤 2：连接本地仓库到 GitHub

创建完成后，GitHub 会显示设置页面。由于我们已有本地仓库，选择 **"…or push an existing repository from the command line"** 部分。

在项目根目录 `d:\AboutWork\AI\code\antig-fina2` 打开终端，执行以下命令：

```bash
# 添加远程仓库（将 YOUR_USERNAME 替换为你的 GitHub 用户名）
git remote add origin https://github.com/YOUR_USERNAME/antig-fina2.git

# 验证远程仓库连接
git remote -v
```

**示例**：
```bash
git remote add origin https://github.com/zhangsan/antig-fina2.git
```

### 步骤 3：推送代码到 GitHub

```bash
# 将本地 master 分支推送到远程仓库（首次推送）
git push -u origin master
```

如果推送过程中提示输入用户名和密码：
- **用户名**：你的 GitHub 用户名
- **密码**：需要使用 **Personal Access Token**（不是账号密码）

> [!TIP]
> GitHub 已不再支持密码验证，需要使用 Personal Access Token。请参考下方"创建访问令牌"章节。

### 步骤 4：验证上传成功

1. 刷新 GitHub 仓库页面
2. 你应该能看到所有项目文件
3. README.md 会自动显示在仓库首页

🎉 **完成！** 你的项目已成功上传到 GitHub！

---

## 🔑 创建 GitHub Personal Access Token

由于 GitHub 不再支持密码验证，推送时需要使用 Personal Access Token：

1. 登录 GitHub
2. 点击右上角头像 → **Settings**
3. 左侧菜单最下方 → **Developer settings**
4. 点击 **Personal access tokens** → **Tokens (classic)**
5. 点击 **Generate new token** → **Generate new token (classic)**
6. 填写信息：
   - **Note**：描述这个 token 的用途（如 "antig-fina2 project"）
   - **Expiration**：选择过期时间（建议选择 90 days 或更长）
   - **Select scopes**：勾选 **repo**（完整仓库访问权限）
7. 点击 **Generate token**
8. **重要**：立即复制生成的 token（离开页面后无法再次查看）

使用 token 推送代码时，在密码提示处粘贴 token 即可。

### 保存凭据（可选）

避免每次推送都输入 token：

**Windows（推荐）**：
```bash
git config --global credential.helper wincred
```

**所有平台**：
```bash
# 凭据缓存 1 小时
git config --global credential.helper cache

# 凭据缓存 1 天（86400 秒）
git config --global credential.helper 'cache --timeout=86400'
```

---

## 🔄 后续推送

完成首次设置后，后续提交和推送非常简单：

```bash
# 1. 查看当前状态
git status

# 2. 添加所有更改
git add .

# 3. 提交更改
git commit -m "描述你的更改"

# 4. 推送到 GitHub
git push
```

**示例工作流程**：
```bash
git status
git add .
git commit -m "feat: 添加新的图表展示功能"
git push
```

---

## 🌿 使用 SSH 连接（高级，可选）

如果不想每次都输入 token，可以配置 SSH 密钥：

### 1. 生成 SSH 密钥

```bash
# 生成新的 SSH 密钥（替换为你的 GitHub 邮箱）
ssh-keygen -t ed25519 -C "your_email@example.com"

# 如果系统不支持 ed25519，使用 RSA
ssh-keygen -t rsa -b 4096 -C "your_email@example.com"
```

按提示操作（默认路径和无密码可直接回车）。

### 2. 添加 SSH 密钥到 GitHub

```bash
# 复制公钥内容（Windows）
cat ~/.ssh/id_ed25519.pub | clip

# 或手动查看并复制
cat ~/.ssh/id_ed25519.pub
```

然后：
1. 登录 GitHub → **Settings** → **SSH and GPG keys**
2. 点击 **New SSH key**
3. **Title**：描述这个密钥（如 "我的工作电脑"）
4. **Key**：粘贴刚才复制的公钥内容
5. 点击 **Add SSH key**

### 3. 修改远程仓库 URL

```bash
# 查看当前远程仓库
git remote -v

# 将 HTTPS URL 改为 SSH URL
git remote set-url origin git@github.com:YOUR_USERNAME/antig-fina2.git
```

现在推送时不再需要输入 token！

---

## 💡 常见问题

### Q1: 推送时提示 "Permission denied"
**解决方案**：
- 检查 token 是否正确
- 确认 token 有 `repo` 权限
- 如果使用 SSH，检查密钥是否正确添加到 GitHub

### Q2: 推送时提示 "Updates were rejected"
**解决方案**：
```bash
# 先拉取远程更改
git pull origin master --rebase

# 然后再推送
git push
```

### Q3: 如何更改远程仓库地址？
```bash
# 查看当前远程仓库
git remote -v

# 修改远程仓库 URL
git remote set-url origin NEW_URL

# 或删除后重新添加
git remote remove origin
git remote add origin NEW_URL
```

### Q4: 如何删除已推送的文件？
```bash
# 从 Git 跟踪中移除（但保留本地文件）
git rm --cached 文件名

# 提交更改
git commit -m "chore: 移除敏感文件"

# 推送
git push
```

---

## 📚 相关资源

- [GitHub 官方文档](https://docs.github.com/)
- [Git 官方教程](https://git-scm.com/book/zh/v2)
- 项目内 [GIT_GUIDE.md](./GIT_GUIDE.md) - 详细的 Git 使用指南

---

**注意**：上传到 GitHub 前，请确保没有包含敏感信息（如 API 密钥、密码等）。如有需要，请添加到 `.gitignore` 文件中。
