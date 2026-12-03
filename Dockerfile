# Máy chủ thi online — App Ngân hàng Hóa học
# Build: docker build -t nhh-cloud-exam ./server
# Chạy local: docker run -p 3000:3000 -e DATABASE_URL="..." -e TEACHER_SECRET="..." nhh-cloud-exam
FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund
COPY . .
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "index.js"]
