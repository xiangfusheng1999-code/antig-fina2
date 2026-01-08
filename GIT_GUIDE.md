# Git 使用指南

本项目已经成功初始化Git版本控制，以下是常用的Git操作命令。

## 📦 当前状态

✅ Git仓库已初始化  
✅ 首次提交已完成（commit: Initial commit）  
✅ 分支：master  

## 🔧 基本操作

### 1️⃣ 查看状态
```bash
# 查看当前工作区状态
git status

# 查看提交历史
git log --oneline

# 查看最近3次提交
git log -3
```

### 2️⃣ 添加和提交更改
```bash
# 添加所有更改的文件
git add .

# 添加特定文件
git add src/main.js

# 提交更改
git commit -m "描述你的更改"

# 快捷方式：添加并提交所有已跟踪文件的更改
git commit -am "描述你的更改"
```

### 3️⃣ 创建标签（版本标记）
```bash
# 创建带注释的标签
git tag -a v1.0.0 -m "第一个稳定版本"

# 创建轻量级标签
git tag v1.0.0

# 查看所有标签
git tag

# 查看标签详情
git show v1.0.0
```

### 4️⃣ 分支管理
```bash
# 创建新分支
git branch feature-new-charts

# 切换分支
git checkout feature-new-charts

# 创建并切换到新分支（快捷方式）
git checkout -b feature-new-charts

# 查看所有分支
git branch

# 合并分支到当前分支
git merge feature-new-charts

# 删除分支
git branch -d feature-new-charts
```

## 📤 远程仓库操作

### 关联远程仓库（GitHub/GitLab等）

> [!IMPORTANT]
> 首次上传到 GitHub，请参考项目根目录的 [GITHUB_SETUP.md](./GITHUB_SETUP.md) 文件，里面有详细的图文步骤说明和常见问题解答。

**快速设置（需先在 GitHub 上创建仓库）**：

```bash
# 1. 添加远程仓库（将 YOUR_USERNAME 替换为你的 GitHub 用户名）
git remote add origin https://github.com/YOUR_USERNAME/antig-fina2.git

# 2. 查看远程仓库配置
git remote -v

# 3. 首次推送到远程仓库
git push -u origin master

# 4. 后续推送（首次推送成功后）
git push
```

> [!TIP]
> GitHub 已不再支持密码验证，推送时需要使用 Personal Access Token 或 SSH 密钥。详见 [GITHUB_SETUP.md](./GITHUB_SETUP.md)。

### 从远程仓库拉取
```bash
# 拉取并合并
git pull

# 仅拉取不合并
git fetch
```

### 管理远程仓库
```bash
# 查看远程仓库信息
git remote show origin

# 修改远程仓库 URL
git remote set-url origin NEW_URL

# 删除远程仓库连接
git remote remove origin
```

## 💾 备份和归档

### 方式1：创建Git归档文件
```bash
# 创建zip归档（包含所有文件，不含.git目录）
git archive --format=zip --output=antig-fina2-v1.0.0.zip HEAD

# 创建tar.gz归档
git archive --format=tar.gz --output=antig-fina2-v1.0.0.tar.gz HEAD

# 归档特定标签
git archive --format=zip --output=antig-fina2-v1.0.0.zip v1.0.0
```

### 方式2：克隆完整仓库（包含历史）
```bash
# 克隆到新位置（包含所有历史记录）
git clone d:\AboutWork\AI\code\antig-fina2 d:\Backup\antig-fina2-backup
```

### 方式3：创建Bundle文件
```bash
# 创建bundle文件（包含完整Git历史，可离线传输）
git bundle create antig-fina2.bundle --all

# 从bundle文件恢复
git clone antig-fina2.bundle antig-fina2-restored
```

## 🔄 常用工作流程

### 日常开发流程
```bash
# 1. 查看当前状态
git status

# 2. 添加更改
git add .

# 3. 提交更改
git commit -m "feat: 添加新功能"

# 4. 推送到远程（如果有）
git push
```

### 版本发布流程
```bash
# 1. 确保所有更改已提交
git status

# 2. 创建版本标签
git tag -a v1.0.0 -m "Release version 1.0.0"

# 3. 推送标签到远程
git push origin v1.0.0

# 4. 创建归档文件
git archive --format=zip --output=release-v1.0.0.zip v1.0.0
```

## 🛡️ 撤销操作

### 撤销未提交的更改
```bash
# 撤销工作区的更改（恢复到最后一次提交）
git checkout -- src/main.js

# 撤销所有工作区更改
git checkout -- .

# 取消暂存（已add但未commit）
git reset HEAD src/main.js
```

### 修改最后一次提交
```bash
# 修改最后一次提交信息
git commit --amend -m "新的提交信息"

# 添加遗漏的文件到最后一次提交
git add forgotten-file.js
git commit --amend --no-edit
```

### 回退到之前的版本
```bash
# 查看历史记录
git log --oneline

# 回退到指定提交（保留更改，但取消提交）
git reset commit-hash

# 完全回退到指定提交（丢弃所有更改）⚠️ 危险操作
git reset --hard commit-hash
```

## 📝 提交信息规范

建议使用语义化提交信息：

- `feat:` 新功能
- `fix:` 修复bug
- `docs:` 文档更新
- `style:` 代码格式调整
- `refactor:` 重构代码
- `test:` 测试相关
- `chore:` 构建/工具配置

示例：
```bash
git commit -m "feat: 添加资产批量刷新功能"
git commit -m "fix: 修复汇率刷新失败的问题"
git commit -m "docs: 更新README安装说明"
```

## 🔍 查看更改

```bash
# 查看工作区和暂存区的差异
git diff

# 查看暂存区和最后一次提交的差异
git diff --staged

# 查看某个文件的修改历史
git log -p src/main.js

# 查看某次提交的详细信息
git show commit-hash
```

## 💡 小贴士

1. **定期提交**：养成频繁提交的习惯，每完成一个小功能就提交
2. **有意义的提交信息**：清晰描述每次提交的内容
3. **使用分支**：开发新功能时创建新分支，避免直接在master上开发
4. **定期备份**：定期推送到远程仓库或创建归档文件
5. **查看历史**：使用`git log`了解项目演进历史

## 🚨 紧急恢复

如果不小心删除了文件或做了错误操作：

```bash
# 查看所有操作历史（包括已删除的提交）
git reflog

# 恢复到某个历史状态
git reset --hard HEAD@{n}
```

---

**项目信息**：
- 项目名称：个人跨市场财务汇总 Dashboard
- 当前版本：1.0.0
- Git仓库已创建时间：2026-01-08
