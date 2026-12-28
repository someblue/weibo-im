# 个人开发者怎样签名和公证 macOS 安装包

Apple Developer Program 按会员年收费，美国价格为 99 美元，实际付款以注册地区显示的金额和币种为准。同一个有效会员可为多个 macOS 和 iOS App 开发、测试和分发。每个 App 使用自己的 Bundle ID。将来上架 iOS 时，在同一团队下配置 Apple Distribution、对应的描述文件及 App Store Connect 记录，再走 TestFlight 或 App Review。[会员权益](https://developer.apple.com/programs/whats-included/) · [注册条件与费用](https://developer.apple.com/programs/enroll/)

**当前[桌面发布](releasing.md#标签发布)只接受已批准的 ad-hoc App，不使用 Developer ID 或 Apple 公证。** 本页保留个人开发者证书背景，不能据此给仓库添加凭据或切换签名模式。Developer ID Application 用于 App，Developer ID Installer 用于安装程序包（.pkg）。[Apple 的证书说明](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/)

## 1. 注册个人会员并找到 Team ID

1. 给自己的 Apple Account 开启双重认证，核对账户里的法定姓名。
2. 打开 Apple Developer 注册页，选择开始注册，以个人身份选择 **Individual / Sole Proprietor**。按页面提示验证身份。如当地要求使用 Apple Developer App，就在 App 的「账户」中继续。
3. 阅读协议，核对本地年费后付款。等会员状态生效，打开开发者账户的 **Membership details**，记下十位 **Team ID**。以个人身份在 App Store 分发时，商店会显示你的法定姓名。[开始注册](https://developer.apple.com/programs/enroll/) · [开发者账户](https://developer.apple.com/account/)

## 2. 在自己的 Mac 上申请证书

1. 打开「钥匙串访问」，菜单选择「钥匙串访问 → 证书助理 → 从证书颁发机构请求证书」。输入邮箱和常用名称，CA 邮箱留空，选「存储到磁盘」，保存 CSR。对应的私钥留在这台 Mac 的登录钥匙串中。[创建 CSR](https://developer.apple.com/help/account/certificates/create-a-certificate-signing-request/)
2. 用 Account Holder 身份进入 **Certificates, Identifiers & Profiles → Certificates → +**，选择 **Developer ID Application**。当前 Xcode 按页面指引选 G2，上传 CSR，生成并下载 .cer。[创建 Developer ID 证书](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/)
3. 在生成 CSR 的同一台 Mac 双击 .cer。在「钥匙串访问 → 登录 → 我的证书」展开 **Developer ID Application: 姓名 (Team ID)**，应看到一把私钥。选择这个身份，右键「导出」，选 .p12，并设置独立导出密码。将 .p12 与密码分别保存在私密位置。
4. 在终端运行下面的命令，确认列表中出现该 Developer ID Application 身份。

   ```sh
   security find-identity -v -p codesigning
   ```

## 3. 发行边界

旧工作流曾支持导入证书并公证。当前候选流程发现旧 Apple 凭据已配置就停止，不自动改用其他签名方式。若未来申请启用，先另行审查独立签名机、凭据隔离、App 与 DMG 签名、公证和票据校验，在干净设备上验收，再更新授权、清单和晋升策略。[Apple 公证指南](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)

自动更新另用项目更新密钥。客户端公钥和四个更新载荷的验签始终必需。
