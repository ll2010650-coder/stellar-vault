/* ============================================================
 * crypto.js — 加密模块（PBKDF2 + AES-256-GCM）
 * 全局命名空间：VaultCrypto
 * 注意：crypto.subtle 仅在安全上下文（localhost / https）下可用
 * ============================================================ */
const VaultCrypto = (function () {
    'use strict';

    // 用于验证主密码是否正确的已知常量串
    const CHECK_CONSTANT = 'STELLAR_VAULT_CHECK';
    // PBKDF2 迭代次数
    const PBKDF2_ITERATIONS = 100000;
    // 盐长度（字节）
    const SALT_LENGTH = 32;
    // AES-GCM 初始向量长度（字节）
    const IV_LENGTH = 12;

    /** 字符串转 ArrayBuffer（UTF-8 编码） */
    function stringToBuffer(str) {
        return new TextEncoder().encode(str).buffer;
    }

    /** ArrayBuffer 转字符串（UTF-8 解码） */
    function bufferToString(buf) {
        return new TextDecoder().decode(buf);
    }

    /** ArrayBuffer 转 Base64 字符串（自实现，分块避免栈溢出） */
    function arrayBufferToBase64(buffer) {
        const bytes = new Uint8Array(buffer);
        let binary = '';
        const chunkSize = 0x8000; // 每次处理 32KB，避免 apply 参数过多
        for (let i = 0; i < bytes.length; i += chunkSize) {
            const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
            binary += String.fromCharCode.apply(null, chunk);
        }
        return btoa(binary);
    }

    /** Base64 字符串转 ArrayBuffer（自实现） */
    function base64ToArrayBuffer(base64) {
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes.buffer;
    }

    /** 生成指定长度的密码学安全随机字节 */
    function randomBytes(length) {
        const buf = new Uint8Array(length);
        window.crypto.getRandomValues(buf);
        return buf;
    }

    /** 生成新盐 */
    function generateSalt() {
        return arrayBufferToBase64(randomBytes(SALT_LENGTH).buffer);
    }

    /**
     * 由主密码派生 AES-GCM 256 位密钥
     * @param {string} masterPassword 主密码
     * @param {string} saltBase64 Base64 编码的盐（32 字节）
     * @returns {Promise<CryptoKey>} 派生出的密钥
     */
    async function deriveKey(masterPassword, saltBase64) {
        // 先将主密码作为 PBKDF2 的原始密钥材料导入
        const keyMaterial = await window.crypto.subtle.importKey(
            'raw',
            stringToBuffer(masterPassword),
            { name: 'PBKDF2' },
            false,
            ['deriveKey']
        );
        // 通过 PBKDF2（SHA-256，10 万次迭代）派生 AES-256-GCM 密钥
        return window.crypto.subtle.deriveKey(
            {
                name: 'PBKDF2',
                salt: base64ToArrayBuffer(saltBase64),
                iterations: PBKDF2_ITERATIONS,
                hash: 'SHA-256'
            },
            keyMaterial,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
    }

    /**
     * 使用 AES-256-GCM 加密文本
     * @param {CryptoKey} key 派生密钥
     * @param {string} plaintext 明文
     * @returns {Promise<string>} 存储格式：base64(iv) + ":" + base64(密文)
     */
    async function encryptText(key, plaintext) {
        const iv = randomBytes(IV_LENGTH); // 每次加密使用全新随机 IV
        const ciphertext = await window.crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: iv },
            key,
            stringToBuffer(plaintext)
        );
        return arrayBufferToBase64(iv.buffer) + ':' + arrayBufferToBase64(ciphertext);
    }

    /**
     * 解密 encryptText 产出的字符串
     * @param {CryptoKey} key 派生密钥
     * @param {string} payload base64(iv)+":"+base64(密文)
     * @returns {Promise<string>} 明文（解密失败会抛异常）
     */
    async function decryptText(key, payload) {
        const sepIndex = payload.indexOf(':');
        if (sepIndex <= 0) throw new Error('密文格式错误');
        const iv = new Uint8Array(base64ToArrayBuffer(payload.slice(0, sepIndex)));
        const ciphertext = base64ToArrayBuffer(payload.slice(sepIndex + 1));
        const plainBuffer = await window.crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: iv },
            key,
            ciphertext
        );
        return bufferToString(plainBuffer);
    }

    /**
     * 创建主密码验证器：用主密钥加密已知常量串
     * 解锁时尝试解密该验证器，成功即说明主密码正确
     */
    async function createVerifier(key) {
        return encryptText(key, CHECK_CONSTANT);
    }

    /**
     * 验证主密码是否正确
     * @returns {Promise<boolean>} true 表示主密码正确
     */
    async function verifyKey(key, verifier) {
        try {
            const plain = await decryptText(key, verifier);
            return plain === CHECK_CONSTANT;
        } catch (e) {
            // GCM 认证失败说明密钥错误
            return false;
        }
    }

    /** 生成 6 位数字临时口令（用于同步包） */
    function generatePassphrase() {
        const bytes = randomBytes(4);
        const num = (bytes[0] << 16 | bytes[1] << 8 | bytes[2]) % 1000000;
        return String(num).padStart(6, '0');
    }

    // 暴露公开 API
    return {
        stringToBuffer,
        bufferToString,
        arrayBufferToBase64,
        base64ToArrayBuffer,
        randomBytes,
        generateSalt,
        deriveKey,
        encryptText,
        decryptText,
        createVerifier,
        verifyKey,
        generatePassphrase
    };
})();
